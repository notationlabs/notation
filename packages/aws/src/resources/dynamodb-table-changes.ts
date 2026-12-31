import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeTableOutput,
  UpdateTableInput,
} from "@notation/blueprints-aws-dynamodb";
import { dynamoDbClient } from "src/resources/utils/aws-clients";
import { toTagList } from "src/resources/tags";
import { mapToStandardError } from "src/resources/utils/errors";
import { sleep } from "src/resources/sleep";
import type {
  GlobalSecondaryIndex,
  TableParams,
  TableUpdateParams,
} from "src/resources/dynamodb/table";

export type TableDescription = DescribeTableOutput["Table"];

type LiveIndex = NonNullable<
  TableDescription["GlobalSecondaryIndexes"]
>[number];

/**
 * One request to make, or something to wait for when it has no `send`. The
 * `id` is the same for as long as the table still needs the change.
 */
type Change = {
  id: string;
  waitingFor: string;
  send?: () => Promise<unknown>;
};

const POLL_MS = 3_000;

// Deploy gives up after 30 attempts, and one change can take minutes, such as
// a new index. So an attempt keeps polling for about a minute.
const POLLS_PER_ATTEMPT = 20;

/**
 * Makes the changes that `next` returns, one after another, until it returns
 * none. DynamoDB takes one kind of change at a time and applies it in the
 * background. `next` reads the table each time, so a later deploy can continue
 * an update that stopped.
 *
 * Each change is sent once, also when a read still returns the table from
 * before it. The context keeps the IDs of the changes that were sent, and
 * `next` receives them.
 */
export async function settle(
  next: (sent: readonly string[]) => Promise<Change | undefined>,
  context: ResourceOperationContext | undefined,
  /** Set for a new table, which a read can report as missing at first. */
  { created = false } = {},
): Promise<void> {
  const sent = [...((context?.Sent as string[] | undefined) ?? [])];
  const callbackContext = () => ({
    ...context,
    ...(created && { Created: true }),
    Sent: sent,
  });
  for (let polls = 1; ; polls++) {
    let waitingFor: string;
    try {
      const change = await next(sent);
      if (!change) return;
      waitingFor = change.waitingFor;
      if (change.send && !sent.includes(change.id)) {
        await change.send();
        sent.push(change.id);
      }
    } catch (error) {
      const missing =
        ResourceNotFoundError.is(error) ||
        matchError(error)?.kind === "not found";
      if (created && missing) {
        waitingFor = "Waiting for DynamoDB to find the new table";
      } else {
        const mapped = mapToStandardError(error);
        if (!ResourceOperationPendingError.is(mapped)) throw mapped;
        throw new ResourceOperationPendingError(mapped.message, {
          retryAfterMs: mapped.retryAfterMs,
          throttled: mapped.throttled,
          callbackContext: callbackContext(),
          cause: error,
        });
      }
    }
    if (polls >= POLLS_PER_ATTEMPT) {
      throw new ResourceOperationPendingError(waitingFor, {
        retryAfterMs: POLL_MS,
        callbackContext: callbackContext(),
      });
    }
    await sleep(POLL_MS);
  }
}

type Target = {
  /** The params to change. The others stay as they are. */
  names: readonly (keyof TableUpdateParams)[];
  params: TableParams;
  /** What the state record holds from before the update. */
  previous: Partial<TableParams>;
  /** The IDs of the changes that this update has sent. */
  sent: readonly string[];
};

/**
 * Returns the next change that makes the table match `params`. A param that is
 * named but not set goes back to the value of a new table.
 */
export async function nextChange(target: Target): Promise<Change | undefined> {
  const { TableName } = target.params;
  const live = await readTable(TableName);
  if (live.TableStatus === "CREATING" || live.TableStatus === "UPDATING") {
    return {
      id: "active",
      waitingFor: `Waiting for the table ${TableName} to become active`,
    };
  }
  if (live.TableStatus !== "ACTIVE") {
    throw new Error(
      `The table ${TableName} can't be changed while its status is ${live.TableStatus}.`,
    );
  }
  // Expiry is last, because it can fail for an hour after its last change.
  // Encryption comes just before it, because a deploy that continues an update
  // can have to change the key again, and DynamoDB limits those changes.
  return (
    (await nextTagChange(target, live)) ??
    (await nextRecoveryChange(target)) ??
    nextSettingChange(target, live) ??
    nextCapacityOrIndexChange(target, live) ??
    nextEncryptionChange(target, live) ??
    (await nextTimeToLiveChange(target))
  );
}

async function nextTagChange(
  { names, params }: Target,
  { TableArn }: TableDescription,
): Promise<Change | undefined> {
  if (!names.includes("Tags")) return undefined;
  const dynamodb = dynamoDbClient();
  const waitingFor = "Waiting for DynamoDB to apply the tags";
  const wanted = params.Tags ?? {};
  const current = await readTags(TableArn);
  const TagKeys = Object.keys(current).filter(
    (key) => !Object.hasOwn(wanted, key),
  );
  // Untags first, so that the table stays within 50 tags.
  if (TagKeys.length > 0) {
    return {
      id: "untag",
      waitingFor,
      send: () => dynamodb.untagResource({ ResourceArn: TableArn, TagKeys }),
    };
  }
  const added = Object.fromEntries(
    Object.entries(wanted).filter(
      ([key, value]) => !Object.hasOwn(current, key) || current[key] !== value,
    ),
  );
  if (Object.keys(added).length === 0) return undefined;
  return {
    id: "tag",
    waitingFor,
    send: () =>
      dynamodb.tagResource({ ResourceArn: TableArn, Tags: toTagList(added) }),
  };
}

async function nextRecoveryChange({
  names,
  params: { TableName, PointInTimeRecoverySpecification: wanted },
}: Target): Promise<Change | undefined> {
  // Turning recovery off loses the history, so nothing turns it off unless
  // config says so.
  if (!wanted || !names.includes("PointInTimeRecoverySpecification")) {
    return undefined;
  }
  const waitingFor = `Waiting for DynamoDB to change point-in-time recovery of ${TableName}`;
  const live = await readPointInTimeRecovery(TableName);
  // For a few seconds, a new table refuses the change.
  if (!live.available) return { id: "backups", waitingFor };
  const send = (specification: typeof wanted) => () =>
    dynamoDbClient().updateContinuousBackups({
      TableName,
      PointInTimeRecoverySpecification: specification,
    });

  if (!wanted.PointInTimeRecoveryEnabled) {
    return live.enabled
      ? { id: "recovery off", waitingFor, send: send(wanted) }
      : undefined;
  }
  // DynamoDB keeps the period when a request leaves it out, and that can be the
  // period of an update that stopped. So deploy always sends the period, and
  // uses DynamoDB's default of 35 days when config has none.
  const RecoveryPeriodInDays = wanted.RecoveryPeriodInDays ?? 35;
  if (live.enabled && live.period === RecoveryPeriodInDays) return undefined;
  return {
    id: "recovery on",
    waitingFor,
    send: send({ PointInTimeRecoveryEnabled: true, RecoveryPeriodInDays }),
  };
}

async function nextTimeToLiveChange({
  names,
  params: { TableName, TimeToLiveSpecification },
}: Target): Promise<Change | undefined> {
  if (!names.includes("TimeToLiveSpecification")) return undefined;
  const wanted = TimeToLiveSpecification ?? { Enabled: false };
  const live = await readTimeToLive(TableName);
  const send = (Enabled: boolean, AttributeName: string) => async () => {
    const dynamodb = dynamoDbClient();
    try {
      await dynamodb.updateTimeToLive({
        TableName,
        TimeToLiveSpecification: { Enabled, AttributeName },
      });
    } catch (error) {
      const known = matchError(error, dynamodb.updateTimeToLive);
      if (known?.kind === "already exists") return;
      if (known?.kind === "retry" && known.code === "ValidationException") {
        throw new Error(
          `DynamoDB allows one change of TimeToLiveSpecification an hour, and the table ${TableName} had one in the last hour. Deploy again later to finish this change.`,
          { cause: error },
        );
      }
      throw error;
    }
  };
  const waitingFor = `Waiting for DynamoDB to change the expiry (TTL) of ${TableName}`;
  if (
    live.Enabled &&
    !(wanted.Enabled && wanted.AttributeName === live.AttributeName)
  ) {
    return {
      id: "expiry off",
      waitingFor,
      send: send(false, live.AttributeName),
    };
  }
  if (!live.Enabled && wanted.Enabled) {
    return {
      id: "expiry on",
      waitingFor,
      send: send(true, wanted.AttributeName),
    };
  }
  return undefined;
}

const updateTable =
  (TableName: string, change: Omit<UpdateTableInput, "TableName">) => () =>
    dynamoDbClient().updateTable({ TableName, ...change });

const settingChange = (
  TableName: string,
  name: keyof TableUpdateParams,
  change: Omit<UpdateTableInput, "TableName">,
): Change => ({
  id: `${name} ${JSON.stringify(change)}`,
  waitingFor: `Waiting for DynamoDB to change ${name} of ${TableName}`,
  send: updateTable(TableName, change),
});

/** The settings that don't depend on the indexes. Each needs its own request. */
function nextSettingChange(
  { names, params }: Target,
  live: TableDescription,
): Change | undefined {
  const update = (
    name: keyof TableUpdateParams,
    change: Omit<UpdateTableInput, "TableName">,
  ) => settingChange(params.TableName, name, change);

  if (names.includes("DeletionProtectionEnabled")) {
    const DeletionProtectionEnabled = params.DeletionProtectionEnabled ?? false;
    if (live.DeletionProtectionEnabled !== DeletionProtectionEnabled) {
      return update("DeletionProtectionEnabled", { DeletionProtectionEnabled });
    }
  }

  if (names.includes("StreamSpecification")) {
    const wanted = params.StreamSpecification ?? { StreamEnabled: false };
    const current = toStream(live);
    // The view type of a stream can't change, so a new type needs a new
    // stream.
    if (
      current.StreamEnabled &&
      !(
        wanted.StreamEnabled && wanted.StreamViewType === current.StreamViewType
      )
    ) {
      return update("StreamSpecification", {
        StreamSpecification: { StreamEnabled: false },
      });
    }
    if (!current.StreamEnabled && wanted.StreamEnabled) {
      return update("StreamSpecification", { StreamSpecification: wanted });
    }
  }

  if (names.includes("TableClass")) {
    const TableClass = params.TableClass ?? "STANDARD";
    if ((live.TableClassSummary?.TableClass ?? "STANDARD") !== TableClass) {
      return update("TableClass", { TableClass });
    }
  }
  return undefined;
}

/**
 * Without a key in config, the table must use the AWS managed key. A read
 * returns the ARN of that key too, and doesn't tell whose key it is. So deploy
 * accepts a key only when this update asked for the AWS managed one.
 *
 * Otherwise the table can have a key that an unfinished update or another team
 * set. Deploy then switches to the key that AWS owns first, which a read does
 * tell apart.
 */
function nextEncryptionChange(
  { names, params, previous, sent }: Target,
  { SSEDescription }: TableDescription,
): Change | undefined {
  if (!names.includes("SSESpecification")) return undefined;
  const { TableName } = params;
  const wanted = params.SSESpecification ?? { Enabled: false };
  const { Status, KMSMasterKeyArn } = SSEDescription ?? {};
  if (
    Status === "ENABLING" ||
    Status === "UPDATING" ||
    Status === "DISABLING"
  ) {
    return {
      id: "encryption",
      waitingFor: `Waiting for DynamoDB to encrypt ${TableName} with another key. Keep the old key enabled`,
    };
  }
  const enabled = Status === "ENABLED";
  const turnOff = settingChange(TableName, "SSESpecification", {
    SSESpecification: { Enabled: false },
  });
  if (!wanted.Enabled) return enabled ? turnOff : undefined;

  const turnOn = settingChange(TableName, "SSESpecification", {
    SSESpecification: { ...wanted, SSEType: "KMS" },
  });
  if (!enabled) return turnOn;
  if (wanted.KMSMasterKeyId) {
    return KMSMasterKeyArn === wanted.KMSMasterKeyId ? undefined : turnOn;
  }
  const before = previous.SSESpecification;
  // The new ARN shows that a known key was replaced, so one change is enough.
  if (
    before?.Enabled &&
    before.KMSMasterKeyId !== undefined &&
    before.KMSMasterKeyId === KMSMasterKeyArn
  ) {
    return turnOn;
  }
  return sent.includes(turnOn.id) ? undefined : turnOff;
}

/**
 * Deletes the indexes that must go, then changes the capacity, then creates
 * the new indexes. A switch to `PROVISIONED` has to give the capacity of every
 * index in the same request, and config has none for an index that must go.
 *
 * Otherwise an index that exists gets a new capacity only when config changes
 * it. Auto scaling may have raised the live one, and setting that back could
 * throttle queries of the index and writes to the table.
 */
function nextCapacityOrIndexChange(
  { names, params, previous }: Target,
  live: TableDescription,
): Change | undefined {
  const { TableName, BillingMode, ProvisionedThroughput } = params;
  const touches = (name: keyof TableUpdateParams) => names.includes(name);
  const waitForIndexes: Change = {
    id: "indexes",
    waitingFor: `Waiting for DynamoDB to build or delete an index of ${TableName}`,
  };
  const indexesBusy = [
    ...(live.GlobalSecondaryIndexes ?? []),
    ...(live.VectorIndexes ?? []),
  ].some(({ IndexStatus }) => IndexStatus !== "ACTIVE");
  const current = live.GlobalSecondaryIndexes ?? [];
  const wanted = params.GlobalSecondaryIndexes;
  // Config that has never set the indexes leaves them alone.
  const changesIndexes = wanted
    ? touches("GlobalSecondaryIndexes") ||
      touches("AttributeDefinitions") ||
      touches("BillingMode")
    : touches("GlobalSecondaryIndexes") &&
      previous.GlobalSecondaryIndexes !== undefined;
  const find = (index: LiveIndex) =>
    wanted?.find(
      (entry) =>
        hasSameShape(index, entry) &&
        hasKeyTypes(live, entry, params.AttributeDefinitions),
    );

  if (changesIndexes) {
    const stale = current.find((index) => !find(index));
    if (stale) {
      if (previous.GlobalSecondaryIndexes === undefined) {
        throw new Error(
          `The table ${TableName} has the index ${stale.IndexName}, but GlobalSecondaryIndexes doesn't have it with the same keys and projection, and deploy can't confirm that it made the index. Add it to GlobalSecondaryIndexes to keep it, or delete it from the table, then deploy again.`,
        );
      }
      if (indexesBusy) return waitForIndexes;
      return {
        ...waitForIndexes,
        id: `delete index ${stale.IndexName}`,
        send: updateTable(TableName, {
          GlobalSecondaryIndexUpdates: [
            { Delete: { IndexName: stale.IndexName! } },
          ],
        }),
      };
    }
  }

  const currentMode = live.BillingModeSummary?.BillingMode ?? "PROVISIONED";
  const waitingFor = `Waiting for DynamoDB to change the capacity of ${TableName}`;
  if (touches("BillingMode") && currentMode !== BillingMode) {
    if (BillingMode === "PAY_PER_REQUEST") {
      return {
        id: BillingMode,
        waitingFor,
        send: updateTable(TableName, { BillingMode }),
      };
    }
    if (indexesBusy) return waitForIndexes;
    const GlobalSecondaryIndexUpdates = current.map((index) => {
      const capacity = find(index)?.ProvisionedThroughput;
      if (!capacity) {
        throw new Error(
          `The table ${TableName} can't change to PROVISIONED, because that needs the capacity of its index ${index.IndexName}. Add the index to GlobalSecondaryIndexes with ProvisionedThroughput.`,
        );
      }
      return {
        Update: {
          IndexName: index.IndexName!,
          ProvisionedThroughput: capacity,
        },
      };
    });
    return {
      id: BillingMode,
      waitingFor,
      send: updateTable(TableName, {
        BillingMode,
        ProvisionedThroughput,
        ...(GlobalSecondaryIndexUpdates.length > 0 && {
          GlobalSecondaryIndexUpdates,
        }),
      }),
    };
  }
  if (
    touches("ProvisionedThroughput") &&
    ProvisionedThroughput &&
    !sameCapacity(live.ProvisionedThroughput, ProvisionedThroughput)
  ) {
    return {
      id: "table capacity",
      waitingFor,
      send: updateTable(TableName, { ProvisionedThroughput }),
    };
  }

  if (!changesIndexes || !wanted) return undefined;
  for (const index of current) {
    const capacity = find(index)?.ProvisionedThroughput;
    const before = previous.GlobalSecondaryIndexes?.find(
      ({ IndexName }) => IndexName === index.IndexName,
    )?.ProvisionedThroughput;
    if (
      capacity &&
      !(before && sameCapacity(before, capacity)) &&
      !sameCapacity(index.ProvisionedThroughput, capacity)
    ) {
      if (index.IndexStatus !== "ACTIVE") return waitForIndexes;
      return {
        id: `index capacity ${index.IndexName}`,
        waitingFor,
        send: updateTable(TableName, {
          GlobalSecondaryIndexUpdates: [
            {
              Update: {
                IndexName: index.IndexName!,
                ProvisionedThroughput: capacity,
              },
            },
          ],
        }),
      };
    }
  }
  // Also waits for the last new index, so that a finished deploy can query it.
  if (indexesBusy) return waitForIndexes;
  const missing = wanted.find(
    ({ IndexName }) => !current.some((index) => index.IndexName === IndexName),
  );
  if (!missing) return undefined;
  const keys = missing.KeySchema.map(({ AttributeName }) => AttributeName);
  return {
    ...waitForIndexes,
    id: `create index ${missing.IndexName}`,
    send: updateTable(TableName, {
      AttributeDefinitions: params.AttributeDefinitions.filter(
        ({ AttributeName }) => keys.includes(AttributeName),
      ),
      GlobalSecondaryIndexUpdates: [{ Create: missing }],
    }),
  };
}

type Capacity = { ReadCapacityUnits?: number; WriteCapacityUnits?: number };

const sameCapacity = (a: Capacity | undefined, b: Capacity) =>
  a?.ReadCapacityUnits === b.ReadCapacityUnits &&
  a?.WriteCapacityUnits === b.WriteCapacityUnits;

/** Whether the index has the name, keys and projection of `wanted`. */
export function hasSameShape(
  index: LiveIndex,
  wanted: GlobalSecondaryIndex,
): boolean {
  const keys = index.KeySchema ?? [];
  const attributes = index.Projection?.NonKeyAttributes ?? [];
  const wantedAttributes =
    wanted.Projection.ProjectionType === "INCLUDE"
      ? wanted.Projection.NonKeyAttributes
      : [];
  return (
    index.IndexName === wanted.IndexName &&
    index.Projection?.ProjectionType === wanted.Projection.ProjectionType &&
    attributes.length === wantedAttributes.length &&
    attributes.every((name) => wantedAttributes.includes(name)) &&
    keys.length === wanted.KeySchema.length &&
    keys.every(
      ({ AttributeName, KeyType }, i) =>
        AttributeName === wanted.KeySchema[i]!.AttributeName &&
        KeyType === wanted.KeySchema[i]!.KeyType,
    )
  );
}

/** Whether the key attributes of the index have the types in config. */
export function hasKeyTypes(
  live: TableDescription,
  index: GlobalSecondaryIndex,
  definitions: TableParams["AttributeDefinitions"] | undefined,
): boolean {
  if (!Array.isArray(definitions)) return true;
  return index.KeySchema.every(({ AttributeName }) => {
    const typeIn = (list: TableDescription["AttributeDefinitions"]) =>
      list.find((entry) => entry.AttributeName === AttributeName)
        ?.AttributeType;
    return typeIn(live.AttributeDefinitions) === typeIn(definitions);
  });
}

export function toStream({
  StreamSpecification: stream,
}: TableDescription): NonNullable<TableParams["StreamSpecification"]> {
  return stream?.StreamEnabled
    ? { StreamEnabled: true, StreamViewType: stream.StreamViewType! }
    : { StreamEnabled: false };
}

/** Maps the error of a read, whose call names the table. */
function readError(error: unknown): unknown {
  const known = matchError(error);
  return known?.kind === "not found"
    ? new ResourceNotFoundError("DynamoDB table was not found", {
        cause: error,
      })
    : mapToStandardError(error, { known });
}

export async function readTable(TableName: string): Promise<TableDescription> {
  try {
    return (await dynamoDbClient().describeTable({ TableName })).Table;
  } catch (error) {
    throw readError(error);
  }
}

export async function readTimeToLive(
  TableName: string,
): Promise<NonNullable<TableParams["TimeToLiveSpecification"]>> {
  try {
    const { TimeToLiveDescription } = await dynamoDbClient().describeTimeToLive(
      { TableName },
    );
    const { TimeToLiveStatus, AttributeName } = TimeToLiveDescription;
    return TimeToLiveStatus === "ENABLED" || TimeToLiveStatus === "ENABLING"
      ? { Enabled: true, AttributeName: AttributeName! }
      : { Enabled: false };
  } catch (error) {
    throw readError(error);
  }
}

export async function readPointInTimeRecovery(TableName: string) {
  try {
    const { ContinuousBackupsDescription: backups } =
      await dynamoDbClient().describeContinuousBackups({ TableName });
    const recovery = backups.PointInTimeRecoveryDescription;
    return {
      available: backups.ContinuousBackupsStatus === "ENABLED",
      enabled: recovery.PointInTimeRecoveryStatus === "ENABLED",
      period: recovery.RecoveryPeriodInDays,
    };
  } catch (error) {
    throw readError(error);
  }
}

/** The table's tags, without those that AWS assigns. */
export async function readTags(
  ResourceArn: string,
): Promise<Record<string, string>> {
  const tags: Record<string, string> = {};
  let NextToken: string | undefined;
  try {
    do {
      const page = await dynamoDbClient().listTagsOfResource({
        ResourceArn,
        NextToken,
      });
      for (const { Key, Value } of page.Tags ?? []) {
        if (!Key.startsWith("aws:")) tags[Key] = Value;
      }
      NextToken = page.NextToken;
    } while (NextToken);
  } catch (error) {
    throw readError(error);
  }
  return tags;
}
