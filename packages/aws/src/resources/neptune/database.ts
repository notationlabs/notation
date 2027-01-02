import * as v from "valibot";
import {
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  assertApplied,
  assertSameDatabase,
  notApplied,
  settled,
  withoutUndefined,
} from "src/resources/utils/database/database";
import { knownError } from "src/resources/utils/database/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import { neptuneTags } from "./tags";

// What NeptuneDBCluster and NeptuneDBInstance share.

type Tags = Record<string, string>;

/** The name of a parameter group, also of a default one such as `default.neptune1.3`. */
export const lowercaseName = v.pipe(
  v.string(),
  v.regex(/^[^A-Z]+$/, "Expected lowercase, as Neptune stores the name"),
);

/** In UTC, such as `sun:04:30-sun:05:30`. */
export const maintenanceWindow = v.pipe(
  v.string(),
  v.regex(
    /^[a-z]{3}:\d\d:\d\d-[a-z]{3}:\d\d:\d\d$/,
    "Expected a window in lowercase, such as sun:04:30-sun:05:30",
  ),
);

/**
 * The client's type asks for a new name with each update. The API doesn't, and a
 * request with a name could rename the database, so none has it.
 */
export type WithoutRename<Input> = Omit<
  Input,
  "NewDBClusterIdentifier" | "NewDBInstanceIdentifier"
>;

export type LiveDatabase = { name: string; id: string; arn: string };

/**
 * Makes an update with one request, and waits until the reads have the change.
 * `request` returns the input and the names of the params that it changes.
 */
export async function updateDatabase<Live, Params extends { Tags?: Tags }>({
  kind,
  recordedId,
  context,
  find,
  describe,
  read,
  request,
  send,
  patch,
  params,
}: {
  kind: string;
  recordedId: string | undefined;
  context: ResourceOperationContext | undefined;
  find: () => Promise<Live>;
  describe: (live: Live) => LiveDatabase & { status: string };
  read: (live: Live, wanted: Params) => object;
  request: (live: Live) => { input: object; sent: string[] };
  send: (input: object) => Promise<unknown>;
  patch: Partial<Params>;
  params: Params;
}): Promise<void> {
  await keepContext(context, async () => {
    const live = await find();
    const { name, id, arn, status } = describe(live);
    assertSameDatabase(kind, name, id, recordedId);
    settled(kind, status, context);
    const wanted = { ...params, ...withoutUndefined(patch) };

    if (Array.isArray(context?.sent)) {
      assertApplied(
        kind,
        notApplied(context.sent as string[], wanted, read(live, wanted)),
        context,
      );
    } else {
      const { input, sent } = request(live);
      if (sent.length > 0) {
        try {
          await send({ ...input, ApplyImmediately: true });
        } catch (error) {
          throw mapToStandardError(error, { known: knownError(error) });
        }
        throw waiting(`the change of ${sent.join(", ")}`, context, { sent });
      }
    }
    if ("Tags" in patch) await neptuneTags.write(arn, wanted.Tags ?? {});
  });
}

/**
 * Sends the delete of a database, and throws the error that makes deploy wait
 * until the database is gone. `snapshot` is the name of the final snapshot.
 */
export async function deleteDatabase(
  kind: string,
  name: string,
  context: ResourceOperationContext | undefined,
  send: () => Promise<unknown>,
  { snapshot, refused }: { snapshot?: string; refused: string },
): Promise<never | void> {
  try {
    await send();
  } catch (error) {
    const known = knownError(error);
    const { message } = error as Error;
    if (known?.kind === "not found") return;
    if (known?.kind === "already exists") {
      throw new ResourceDeletionRefusedError(
        `${message} A snapshot named ${snapshot} already exists, so Neptune deleted nothing. Set FinalDBSnapshotIdentifier to a new name and deploy, and then delete the ${kind}.`,
        { cause: error },
      );
    }
    if (known?.kind === "refused") {
      throw new ResourceDeletionRefusedError(
        `${message} Neptune deleted nothing. ${refused}`,
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
  throw waiting(`Neptune to delete ${name}`, context, { deleting: true });
}
