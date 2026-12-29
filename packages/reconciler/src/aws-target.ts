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
  "aws/sqs/Queue": { arn: "QueueArn", service: "sqs" },
};

export function isAwsType(type: string): boolean {
  return Object.hasOwn(AWS_TYPES, type);
}

/** Thrown when a command would work on AWS resources in the wrong place. */
export class AwsTargetError extends Error {
  readonly _tag = "AwsTargetError" as const;
  /**
   * The target that the user can confirm, such as `123456789012/eu-west-2`.
   * Set only when state doesn't say where the resources are.
   */
  readonly confirm?: string;

  constructor(message: string, options: { confirm?: string } = {}) {
    super(message);
    this.name = "AwsTargetError";
    if (options.confirm) this.confirm = options.confirm;
  }

  static is(error: unknown): error is AwsTargetError {
    return hasTag(error, "AwsTargetError");
  }
}

export type AwsTargetCheck = {
  deploymentId: string;
  operation: AwsOperation;
  /** The records of the stage. Those of other providers are ignored. */
  records: StateNode[];
  /** What an earlier deploy saved. It counts only for the AWS records. */
  saved?: AwsTarget;
  /** The account is left out until AWS has been asked for it. */
  current: { region: string; accountId?: string };
  /** What the user passed as `--confirm-target`. */
  confirmed?: string;
};

/** Each kept record lists the retired indexes that destroy may still delete. */
export type AwsSelection = { keep: Record<string, number[]> };

/**
 * Throws unless the AWS records of a stage are at the current target.
 *
 * A record is where its own ARN or queue URL says, and otherwise at the saved
 * target. When a record has neither, the other records of the stage say where
 * it is. When they can't either, the user has to confirm the target.
 *
 * A stage whose records are in several places can only be destroyed, one
 * place at a time. The result has the IDs of the records that destroy must
 * then keep.
 */
export function checkAwsTarget(check: AwsTargetCheck): AwsSelection {
  const { records, current, operation } = check;
  const aws = records.filter(({ type }) => isAwsType(type));
  if (current.accountId !== undefined) assertConfirmedTarget(check);

  const confirmed =
    current.accountId && check.confirmed
      ? { region: current.region, accountId: current.accountId }
      : undefined;
  const located = aws.map((node) => locate(node, check.saved, confirmed));
  // The old instance must be located before we can delete its replacement.
  const missing = located.filter(
    ({ retired, places }) => places.length && retired.includes(undefined),
  );
  if (missing.length) {
    if (!current.accountId) return { keep: {} };
    throw unknownTarget(
      check,
      missing.map(({ id }) => ({ id: id + " (retired)" })),
    );
  }
  const placesById = new Map(located.map(({ id, places }) => [id, places]));
  const places = [...placesById.values()].flat();
  const regions = new Set(places.filter(({ region }) => region).map(format));
  const accounts = new Set(places.map(({ accountId }) => accountId));
  const split = regions.size > 1 || accounts.size > 1;

  const elsewhere = places.filter((place) => !isAt(place, current));
  if (elsewhere.length > 0 && !split) {
    const regional = elsewhere.find(({ region }) => region);
    throw wrongTarget(check, regional ?? elsewhere[0]!);
  }
  // A legacy create can have happened in a different region from both
  // its predecessor and its siblings. Keep it until the user confirms.
  const unfinished = located.filter(
    (record) =>
      !record.current &&
      (record.places.length || (regions.size && record.unfinished)),
  );
  const partial =
    operation === "destroy" && unfinished.length > 0 && !check.confirmed;
  const unknown = located.filter(({ places, global }) => {
    if (places.length > 0) return false;
    if (global) return accounts.size !== 1;
    return split || regions.size === 0;
  });
  const selection =
    split || partial
      ? selectDestroy(
          check,
          located,
          regions.size > 0,
          split,
          partial ? unfinished : [],
          unknown,
        )
      : { keep: {} };
  if (unknown.length > 0 && current.accountId && !check.confirmed) {
    throw unknownTarget(check, unknown);
  }
  if (
    operation !== "destroy" &&
    unfinished.length &&
    current.accountId &&
    !check.confirmed
  ) {
    throw unknownTarget(check, unfinished);
  }
  return selection;
}

type Located = ReturnType<typeof locate>;

function selectDestroy(
  check: AwsTargetCheck,
  located: Located[],
  regional: boolean,
  split: boolean,
  unfinished: Located[],
  unknown: Located[],
): AwsSelection {
  const { current, records } = check;
  const keep = new Map<string, number[]>(records.map(({ id }) => [id, []]));
  let progress = false;
  if (check.operation === "destroy") {
    for (const record of located) {
      const { id, places } = record;
      // Leave IAM until regional cleanup is done.
      if (
        places.length &&
        !(record.global && regional) &&
        !unfinished.includes(record) &&
        places.every((at) => isAt(at, current))
      ) {
        keep.delete(id);
        progress = true;
        continue;
      }
      // Remove old copies first so the replacement keeps its recovery status.
      if (record.current && isAt(record.current, current)) continue;
      const indexes = record.retired.flatMap((old, index) =>
        old && isAt(old, current) ? [index] : [],
      );
      if (indexes.length) {
        keep.set(id, indexes);
        progress = true;
      }
    }
  }
  if (!progress && split) {
    throw splitStage(
      check,
      new Map(located.map(({ id, places }) => [id, places])),
    );
  }
  for (const { id } of unknown) keep.delete(id);
  return { keep: Object.fromEntries(keep) };
}

export type AwsStageOptions = {
  deploymentId: string;
  resources: { type: string }[];
  records: StateNode[];
  state: SavedTargetBackend;
  aws?: () => Promise<AwsSession>;
  confirmTarget?: string;
};

export type SavedTargetBackend = Pick<StateBackend, "values"> & {
  /** What the last deploy saved, if the backend keeps it. */
  awsTarget?(): Promise<AwsTarget | undefined>;
};

/**
 * Checks a stage with `checkAwsTarget` against the current region, and then
 * against the current account, which takes a request to AWS. A stage without
 * AWS needs neither.
 *
 * `save` is the target to save before a change, if it isn't saved yet.
 */
export async function checkAwsStage(
  opts: AwsStageOptions,
  operation: AwsOperation,
): Promise<AwsSelection & { save: AwsTarget | null }> {
  const { records, deploymentId, confirmTarget: confirmed } = opts;
  const recorded = records.some(({ type }) => isAwsType(type));
  const declared = opts.resources.some(({ type }) => isAwsType(type));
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
  const check = { deploymentId, operation, records, saved, confirmed };
  checkAwsTarget({ ...check, current: { region } });
  const current = { accountId: await session.accountId(), region };
  const selection = checkAwsTarget({ ...check, current });
  const isSaved = saved && format(saved) === format(current);
  // A failed partial destroy can leave a confirmed record beside only
  // foreign ARNs. Remember its location before removing any evidence.
  const bind = !Object.keys(selection.keep).length || (!saved && confirmed);
  return { ...selection, save: bind && !isSaved ? current : null };
}

/** The error of a destroy that deleted one place of a split stage. */
export function keptElsewhere(
  deploymentId: string,
  kept: StateNode[],
  saved: AwsTarget | undefined,
) {
  const placesById = new Map(
    kept
      .filter(({ type }) => isAwsType(type))
      .map((node) => [node.id, locate(node, saved).places]),
  );
  if ([...placesById.values()].some((places) => !places.length)) {
    return new AwsTargetError(
      `Check the location of the remaining AWS resources of ${deploymentId} before running destroy again.\n${listPlaces(placesById)}`,
    );
  }
  return new AwsTargetError(
    `Notation deleted the resources of ${deploymentId} that are in the current AWS account and region. The stage still has resources in another place.\n${listPlaces(placesById)}\nRun notation destroy again with AWS_REGION and the credentials for that place. The last run also deletes the resources that have no AWS region.`,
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
  const { arn, service } = AWS_TYPES[type]!;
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

function isAt(place: Place, current: AwsTargetCheck["current"]): boolean {
  return (
    (!place.partition || place.partition === awsPartition(current.region)) &&
    (!place.region || place.region === current.region) &&
    (!current.accountId || place.accountId === current.accountId)
  );
}

function format({ accountId, region }: Partial<AwsTarget>): string {
  return [accountId, region].filter(Boolean).join("/");
}

function assertConfirmedTarget({ confirmed, current }: AwsTargetCheck) {
  if (!confirmed || confirmed === format(current)) return;
  throw new AwsTargetError(
    `--confirm-target is ${confirmed}, but the current AWS target is ${format(current)}. Notation has changed nothing.`,
  );
}

function wrongTarget(check: AwsTargetCheck, place: Place) {
  const { deploymentId, current } = check;
  if (place.partition && place.partition !== awsPartition(current.region)) {
    return new AwsTargetError(
      `${deploymentId} uses AWS partition ${place.partition}, but AWS_REGION is ${current.region}. Use credentials and a region in ${place.partition}.`,
    );
  }
  const wrongRegion = place.region && place.region !== current.region;
  const deployed = `${deploymentId} is deployed to AWS account ${place.accountId}${place.region ? ` in ${place.region}` : ""}`;
  return new AwsTargetError(
    wrongRegion
      ? `${deployed}, but AWS_REGION is ${current.region}. Notation has changed nothing. Set AWS_REGION to ${place.region} and run the command again.`
      : `${deployed}, but the current AWS credentials belong to account ${current.accountId}. Notation has changed nothing. Use credentials for account ${place.accountId} and run the command again.`,
  );
}

function splitStage(check: AwsTargetCheck, placesById: Map<string, Place[]>) {
  const { deploymentId, operation, current } = check;
  const problem =
    operation === "destroy"
      ? `None of them can be deleted from ${format(current)}. Run notation destroy in each listed account and region, starting with retired instances.`
      : `Notation can't ${operation} it. Run notation destroy in each listed account and region, starting with retired instances, and then deploy again.`;
  return new AwsTargetError(
    `${deploymentId} has AWS resources in more than one place.\n${listPlaces(placesById)}\n${problem} Set AWS_REGION and the credentials for that place. Each run deletes only the resources that are there.`,
  );
}

function unknownTarget(check: AwsTargetCheck, unknown: { id: string }[]) {
  const target = format(check.current);
  const ids = unknown.map(({ id }) => id).join(", ");
  return new AwsTargetError(
    `Notation can't tell which AWS account and region these resources of ${check.deploymentId} are in: ${ids}.\nThe current target is ${target}. If they are in another place, a deploy or destroy from here leaves them behind.\nIf all of them are there, run the command again with --confirm-target ${target}.`,
    { confirm: target },
  );
}

function listPlaces(placesById: Map<string, Place[]>): string {
  const idsByPlace = new Map<string, string[]>();
  for (const [id, places] of placesById) {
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
