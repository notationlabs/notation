import { awsPartition } from "@notation/utils";
import { hasTag } from "@notation/resource";
import type { StateBackend, StateNode } from "@notation/state";

// The same rule in Blood: blood/packages/cli/aws_target.blood

/** The account and the region that a stage deploys its AWS resources to. */
export type AwsTarget = { accountId: string; region: string };

/** Where the AWS calls of this process go. */
export type AwsSession = {
  region(): string;
  accountId(): Promise<string>;
};

export type AwsOperation = "plan" | "deploy" | "destroy";

/** A global resource, such as a role, has an account and no region. */
type Place = { accountId: string; region?: string; partition?: string };

/**
 * The AWS types, each with the output that holds the resource's own ARN. An
 * ARN of another resource, such as the target of a rule, proves nothing.
 */
const AWS_TYPES: Record<
  string,
  { arn?: string; service?: string; global?: true }
> = {
  "aws/apiGateway/Api": { arn: "ExecuteApiSourceArn", service: "execute-api" },
  "aws/apiGateway/Authorizer": {},
  "aws/apiGateway/LambdaIntegration": {},
  "aws/apiGateway/Route": {},
  "aws/apiGateway/Stage": {},
  "aws/dynamodb/Table": { arn: "TableArn", service: "dynamodb" },
  "aws/eventBridge/DefaultEventBus": { arn: "Arn", service: "events" },
  "aws/eventBridge/EventBus": { arn: "Arn", service: "events" },
  "aws/eventBridge/rule": { arn: "Arn", service: "events" },
  "aws/lambda/LambdaEventSourceMapping": {
    arn: "EventSourceMappingArn",
    service: "lambda",
  },
  "aws/lambda/LambdaFunction": { arn: "FunctionArn", service: "lambda" },
  "aws/lambda/LambdaFunctionConcurrency": {},
  "aws/lambda/LambdaIamRole": { arn: "Arn", service: "iam", global: true },
  "aws/lambda/LambdaLogGroup": {},
  "aws/lambda/LambdaPermission": {},
  "aws/lambda/LambdaRolePolicy": { global: true },
  "aws/lambda/LambdaRolePolicyAttachment": { global: true },
  // The ARN of a bucket has no account and no region.
  "aws/s3/Bucket": {},
  "aws/s3/BucketPolicy": {},
  "aws/scheduler/Schedule": { arn: "Arn", service: "scheduler" },
  "aws/sns/Topic": { arn: "TopicArn", service: "sns" },
  "aws/sqs/Queue": { arn: "QueueArn", service: "sqs" },
};

const AWS_PACKAGE = "@notation/aws/resources";

/**
 * Whether a resource or its record goes to the account and the region of the
 * stage. Every class of `@notation/aws` does, also one that `AWS_TYPES` doesn't
 * list. Then only the saved target says where it is.
 */
export function isAwsResource(resource: {
  type: string;
  provider?: string;
}): boolean {
  const { type, provider } = resource;
  return (
    Object.hasOwn(AWS_TYPES, type) ||
    provider === AWS_PACKAGE ||
    Boolean(provider?.startsWith(`${AWS_PACKAGE}/`))
  );
}

/** Thrown when a command would work on AWS resources in the wrong place. */
export class AwsTargetError extends Error {
  readonly _tag = "AwsTargetError" as const;
  /**
   * The target that the user can confirm, such as `123456789012/eu-west-2`.
   * Set only when state doesn't say where the resources are.
   */
  readonly confirm?: string;
  /** Whether the run may have changed something before it stopped. */
  readonly changed: boolean;

  constructor(
    message: string,
    options: { confirm?: string; changed?: boolean } = {},
  ) {
    super(message);
    this.changed = options.changed ?? false;
    this.name = "AwsTargetError";
    if (options.confirm) this.confirm = options.confirm;
  }

  static is(error: unknown): error is AwsTargetError {
    return hasTag(error, "AwsTargetError");
  }
}

type AwsCheck = {
  deploymentId: string;
  operation: AwsOperation;
  region: string;
  confirmed?: string;
};

/** Each kept record lists the retired indexes that destroy may still delete. */
export type AwsSelection = { keep: Record<string, number[]> };

export type AwsStageOptions = {
  deploymentId: string;
  resources: { type: string; provider?: string }[];
  records: StateNode[];
  state: SavedTargetBackend;
  aws?: () => Promise<AwsSession>;
  confirmTarget?: string;
};

export type SavedTargetBackend = Pick<StateBackend, "values"> & {
  /** What the last deploy saved, if the backend keeps it. */
  awsTarget?(): Promise<AwsTarget | undefined>;
};

/** Returns the target to save before a change, if it isn't saved yet. */
export async function checkAwsStage(
  opts: AwsStageOptions,
  operation: AwsOperation,
): Promise<AwsSelection & { save: AwsTarget | null }> {
  const { records, deploymentId, confirmTarget: confirmed } = opts;
  const recorded = records.some(isAwsResource);
  const declared = opts.resources.some(isAwsResource);
  if (!recorded && !(declared && operation === "deploy")) {
    return { keep: {}, save: null };
  }
  if (!opts.aws) {
    throw new Error(
      `${deploymentId} has AWS resources, but this host gives no AWS session to check their account and region with.`,
    );
  }
  const session = await opts.aws();
  const region = session.region();
  // Without a record, no resource depends on the saved target. The first
  // deploy can have failed in the wrong region.
  const saved = recorded ? await opts.state.awsTarget?.() : undefined;
  const check = { deploymentId, operation, region, confirmed };
  const locations = locateStage(records, saved);
  checkLocal(check, locations);
  const current = { accountId: await session.accountId(), region };
  const selection = checkAccount(check, locations, current);
  const isSaved = saved && format(saved) === format(current);
  // A failed partial destroy can leave a confirmed record beside only
  // foreign ARNs. Remember its location before removing any evidence.
  const bind = !Object.keys(selection.keep).length || (!saved && confirmed);
  return { ...selection, save: bind && !isSaved ? current : null };
}

/**
 * Checks a run that a version without this check started, before this version
 * continues it. That run has no `--confirm-target`, and its interrupted create
 * can have no known place. It goes on if every place that is known is right.
 */
export async function checkStartedRun(
  opts: AwsStageOptions,
  operation: "deploy" | "destroy",
): Promise<void> {
  let keep: AwsSelection["keep"];
  try {
    ({ keep } = await checkAwsStage(opts, operation));
  } catch (error) {
    if (!AwsTargetError.is(error) || !error.confirm) throw error;
    const [accountId, region] = error.confirm.split("/") as [string, string];
    const { places } = locateStage(
      opts.records,
      await opts.state.awsTarget?.(),
    );
    const here = (place: Place) =>
      place.accountId === accountId && inRegion(place, region);
    if (places.length && places.every(here)) return;
    throw error;
  }
  if (Object.keys(keep).length) {
    throw new AwsTargetError(
      `An older version of Notation started this destroy of ${opts.deploymentId}, and it can't leave out resources that are in another place. This version has changed nothing. Run notation destroy again.`,
    );
  }
}

type Locations = ReturnType<typeof locateStage>;

function locateStage(
  records: StateNode[],
  saved?: AwsTarget,
  confirmed?: AwsTarget,
) {
  const located = records
    .filter(isAwsResource)
    .map((node) => locate(node, saved, confirmed));
  const places = located.flatMap((record) => record.places);
  const regions = new Set(
    places.flatMap((place) => (place.region ? [place.region] : [])),
  );
  const accounts = new Set(places.map((place) => place.accountId));
  const split = regions.size > 1 || accounts.size > 1;
  const regional = regions.size > 0;
  const missing = located
    .filter(
      (record) => record.places.length && record.retired.includes(undefined),
    )
    .map((record) => record.id + " (retired)");
  // An interrupted create can be elsewhere even when its siblings agree.
  const unfinished = located
    .filter(
      (record) =>
        !record.current &&
        (record.places.length || (regional && record.unfinished)),
    )
    .map((record) => record.id);
  const unknown = located
    .filter(
      (record) =>
        !record.places.length &&
        (record.global ? accounts.size !== 1 : split || !regional),
    )
    .map((record) => record.id);
  return {
    records,
    saved,
    located,
    places,
    split,
    regional,
    missing,
    unfinished,
    unknown,
  };
}

function checkLocal(check: AwsCheck, locations: Locations) {
  // Confirming a retired copy can turn a wrong region into a split stage.
  if (locations.missing.length) return;
  const { region } = check;
  if (locations.split) {
    selectDestroy(check, locations, region, (place) => inRegion(place, region));
    return;
  }
  const elsewhere = locations.places.filter(
    (place) => !inRegion(place, region),
  );
  const wrong = elsewhere.find((place) => place.region) ?? elsewhere[0];
  if (wrong) throw wrongRegion(check, wrong);
}

function checkAccount(
  check: AwsCheck,
  locations: Locations,
  current: AwsTarget,
): AwsSelection {
  const { confirmed, operation } = check;
  const target = format(current);
  if (confirmed && confirmed !== target) {
    throw new AwsTargetError(
      `--confirm-target is ${confirmed}, but the current AWS target is ${target}. Nothing was changed.`,
    );
  }
  if (
    confirmed &&
    locations.located.some((record) => record.retired.includes(undefined))
  ) {
    locations = locateStage(locations.records, locations.saved, current);
    if (!locations.split) checkLocal(check, locations);
  }
  const { missing, split, places, unknown, unfinished } = locations;
  if (missing.length) throw unknownTarget(check, target, missing);
  if (!split) {
    const elsewhere = places.filter(
      (place) => place.accountId !== current.accountId,
    );
    const wrong = elsewhere.find((place) => place.region) ?? elsewhere[0];
    if (wrong) throw wrongAccount(check, wrong, current.accountId);
  }
  const partial = operation === "destroy" && unfinished.length && !confirmed;
  const selection =
    split || partial
      ? selectDestroy(
          check,
          locations,
          target,
          (place) =>
            inRegion(place, current.region) &&
            place.accountId === current.accountId,
        )
      : { keep: {} };
  if (!confirmed) {
    if (unknown.length) throw unknownTarget(check, target, unknown);
    if (operation !== "destroy" && unfinished.length) {
      throw unknownTarget(check, target, unfinished);
    }
  }
  return selection;
}

function selectDestroy(
  check: AwsCheck,
  locations: Locations,
  target: string,
  here: (place: Place) => boolean,
): AwsSelection {
  const { records, located, regional, split, unknown, unfinished } = locations;
  if (check.operation !== "destroy") throw splitStage(check, target, located);
  const keep = new Map<string, number[]>(records.map(({ id }) => [id, []]));
  let progress = false;
  for (const record of located) {
    // Leave IAM until regional cleanup is done.
    const pending = !check.confirmed && unfinished.includes(record.id);
    if (
      !pending &&
      !(record.global && regional) &&
      record.places.length &&
      record.places.every(here)
    ) {
      keep.delete(record.id);
      progress = true;
      continue;
    }
    // Remove old copies first so the replacement keeps its recovery status.
    if (record.current && here(record.current)) continue;
    const indexes = record.retired.flatMap((old, index) =>
      old && here(old) ? [index] : [],
    );
    if (indexes.length) {
      keep.set(record.id, indexes);
      progress = true;
    }
  }
  if (split && !progress) throw splitStage(check, target, located);
  if (check.confirmed) {
    for (const id of unknown) keep.delete(id);
  }
  return { keep: Object.fromEntries(keep) };
}

/** The error of a destroy that deleted one place of a split stage. */
export function keptElsewhere(
  deploymentId: string,
  kept: StateNode[],
  saved: AwsTarget | undefined,
) {
  const { located } = locateStage(kept, saved);
  if (located.some((record) => !record.places.length)) {
    return new AwsTargetError(
      `Check the location of the remaining AWS resources of ${deploymentId} before running destroy again.\n${listPlaces(located)}`,
      { changed: true },
    );
  }
  return new AwsTargetError(
    `Notation deleted the resources of ${deploymentId} that are in the current AWS account and region. The stage still has resources in another place.\n${listPlaces(located)}\nRun notation destroy again with AWS_REGION and the credentials for that place. The last run also deletes the resources that have no AWS region.`,
    { changed: true },
  );
}

function locate(node: StateNode, saved?: AwsTarget, confirmed?: AwsTarget) {
  const current = instancePlace(node, node.output, saved);
  const retired = (node.retired ?? []).map(({ output }) =>
    instancePlace(node, output, saved ?? confirmed),
  );
  return {
    id: node.id,
    global: isGlobal(node.type),
    unfinished: node.needsRead || node.lastOperation === "creating",
    current,
    retired,
    places: [current, ...retired].filter((place) => place !== undefined),
  };
}

function instancePlace(
  node: StateNode,
  output: Record<string, unknown>,
  saved?: AwsTarget,
): Place | undefined {
  const own = ownPlace(node, output);
  if (own || !saved) return own;
  return {
    accountId: saved.accountId,
    partition: awsPartition(saved.region),
    region: isGlobal(node.type) ? undefined : saved.region,
  };
}

function ownPlace(
  node: StateNode,
  output: Record<string, unknown>,
): Place | undefined {
  const { type, id } = node;
  const { arn, service } = AWS_TYPES[type] ?? {};
  const value = arn && output[arn];
  const place = parseArn(value, service, isGlobal(type));
  if (type !== "aws/sqs/Queue") return place;

  // Delete uses the URL. An ARN alone cannot clear a conflicting URL.
  const url = parseQueueUrl(output.QueueUrl);
  if (url && place && format(url) !== format(place)) {
    throw new AwsTargetError(
      `${id} has conflicting AWS targets. QueueArn is in ${format(place)} and QueueUrl is in ${format(url)}. Check the queue before retrying.`,
    );
  }
  return place ?? url;
}

function parseArn(
  value: unknown,
  service: string | undefined,
  global: boolean,
): Place | undefined {
  if (typeof value !== "string") return;
  const [prefix, scope, kind, region, accountId, resource] = value.split(":");
  if (
    prefix !== "arn" ||
    !scope ||
    !resource ||
    kind !== service ||
    !isAccountId(accountId) ||
    global !== (region === "")
  ) {
    return;
  }
  if (global) return { accountId, partition: scope };
  if (!region) return;
  // Notation constructs ExecuteApiSourceArn. Older releases always put
  // "aws" there, even for an API whose region is in another partition.
  const partition =
    service === "execute-api" && scope === "aws" ? awsPartition(region) : scope;
  return { accountId, region, partition };
}

function parseQueueUrl(value: unknown): Place | undefined {
  if (typeof value !== "string") return;
  const [, region, accountId] =
    /^https:\/\/sqs\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?\/(\d{12})\/[^/?#]+$/.exec(
      value,
    ) ?? [];
  return region && accountId ? { accountId, region } : undefined;
}

function isAccountId(value: string | undefined): value is string {
  return /^\d{12}$/.test(value ?? "");
}

function isGlobal(type: string): boolean {
  return AWS_TYPES[type]?.global === true;
}

function inRegion(place: Place, region: string) {
  return (
    (!place.partition || place.partition === awsPartition(region)) &&
    (!place.region || place.region === region)
  );
}

function format({ accountId, region }: Place) {
  return region ? `${accountId}/${region}` : accountId;
}

function wrongRegion({ deploymentId, region }: AwsCheck, place: Place) {
  if (place.partition && place.partition !== awsPartition(region)) {
    return new AwsTargetError(
      `${deploymentId} uses AWS partition ${place.partition}, but AWS_REGION is ${region}. Use credentials and a region in ${place.partition}.`,
    );
  }
  return new AwsTargetError(
    `${deploymentId} is deployed to AWS account ${place.accountId} in ${place.region}, but AWS_REGION is ${region}. Nothing was changed. Set AWS_REGION to ${place.region} and run the command again.`,
  );
}

function wrongAccount(
  { deploymentId }: AwsCheck,
  place: Place,
  accountId: string,
) {
  const at = place.region ? ` in ${place.region}` : "";
  return new AwsTargetError(
    `${deploymentId} is deployed to AWS account ${place.accountId}${at}, but the current AWS credentials belong to account ${accountId}. Nothing was changed. Use credentials for account ${place.accountId} and run the command again.`,
  );
}

type Located = ReturnType<typeof locate>;

function splitStage(
  { deploymentId, operation }: AwsCheck,
  target: string,
  located: Located[],
) {
  const problem =
    operation === "destroy"
      ? `None of them can be deleted from ${target}. Run notation destroy in each listed account and region, starting with retired instances.`
      : `Notation can't ${operation} it. Run notation destroy in each listed account and region, starting with retired instances, and then deploy again.`;
  return new AwsTargetError(
    `${deploymentId} has AWS resources in more than one place.\n${listPlaces(located)}\n${problem} Set AWS_REGION and the credentials for that place. Each run deletes only the resources that are there.`,
  );
}

function unknownTarget(check: AwsCheck, target: string, ids: string[]) {
  return new AwsTargetError(
    `Notation can't tell which AWS account and region these resources of ${check.deploymentId} are in: ${ids.join(", ")}.\nThe current target is ${target}. If they are in another place, a deploy or destroy from here leaves them behind.\nIf all of them are there, run the command again with --confirm-target ${target}.`,
    { confirm: target },
  );
}

function listPlaces(located: Located[]): string {
  const idsByPlace = new Map<string, string[]>();
  for (const { id, places } of located) {
    const names = places.length > 0 ? places.map(format) : ["unknown"];
    for (const name of new Set(names)) {
      idsByPlace.set(name, [...(idsByPlace.get(name) ?? []), id]);
    }
  }
  return [...idsByPlace.keys()]
    .sort()
    .map((place) => `  ${place}: ${idsByPlace.get(place)!.sort().join(", ")}`)
    .join("\n");
}
