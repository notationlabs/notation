import * as v from "valibot";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
} from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import type { Context } from "./shared";

// Every VPC has these settings. Nothing creates or deletes them, so a VPC whose
// setting has the default counts as one without it.

export const vpcId = v.pipe(
  v.string(),
  v.regex(/^vpc-[0-9a-f]+$/, "Expected the ID of a VPC"),
);

/** How often a read can show the value from before a change. */
const STALE_READS = 3;

/** The operations of one setting. AWS applies some values only after a while. */
export function vpcSetting<Value extends string>(setting: {
  name: string;
  /** What a VPC has until someone changes it. */
  unset: Value;
  /** Returns the state of the setting, or undefined if it was never set. */
  read: (vpc: string) => Promise<string | undefined>;
  /** The setting for each state that AWS has finished applying. */
  settled: Record<string, Value>;
  write: (vpc: string, value: Value) => Promise<unknown>;
}) {
  const nameOf = (vpc: string) => `${setting.name} of ${vpc}`;
  const read = async (vpc: string, context: Context): Promise<Value> => {
    const state = await readOrMissing(nameOf(vpc), () => setting.read(vpc));
    if (state === undefined) return setting.unset;
    const value = setting.settled[state];
    if (value === undefined) {
      throw waiting(`${nameOf(vpc)}, which is ${state}`, context);
    }
    return value;
  };
  const taken = (vpc: string, live: string) =>
    new Error(
      `${nameOf(vpc)} is already ${live}, and Notation can't confirm that this deployment set it. If an earlier deploy was interrupted, it may have done so. Find out who needs the setting. Change it back to ${setting.unset} in AWS and deploy again only if nobody does.`,
    );

  return {
    read,

    /** Sets the value only if nobody has changed the setting before. */
    create: (vpc: string, wanted: Value, context: Context): Promise<void> =>
      keepContext(context, async () => {
        const live = await read(vpc, context);
        if (context?.sent && live === wanted) return;
        if (live !== setting.unset) throw taken(vpc, live);
        if (live === wanted) return;
        try {
          await setting.write(vpc, wanted);
        } catch (error) {
          if (!awsCallMayHaveTakenEffect(error)) {
            throw mapToStandardCreateError(error);
          }
          throw waiting(`the answer of AWS about ${nameOf(vpc)}`, context, {
            sent: true,
          });
        }
      }),

    update: (vpc: string, wanted: Value, context: Context): Promise<void> =>
      keepContext(context, async () => {
        const live = await read(vpc, context);
        if (live === wanted) return;
        const stale = Number(context?.stale ?? 0);
        if (context?.sent && stale >= STALE_READS) {
          throw new Error(
            `AWS accepted ${wanted} for ${nameOf(vpc)}, but it is still ${live}. Check it in AWS before you deploy again.`,
          );
        }
        if (!context?.sent) await change(() => setting.write(vpc, wanted));
        throw waiting(`AWS to change ${nameOf(vpc)}`, context, {
          sent: true,
          stale: context?.sent ? stale + 1 : 0,
        });
      }),

    /** Brings back the default, unless someone else has changed the setting. */
    delete: (
      vpc: string,
      recorded: string | undefined,
      context: Context,
    ): Promise<void> =>
      keepContext(context, async () => {
        const live = await orMissing(read(vpc, context));
        if (live === undefined || live === setting.unset) return;
        if (!context?.sent) {
          // Someone else may need the new value.
          if (live !== recorded) return;
          await remove(() => setting.write(vpc, setting.unset));
        }
        throw waiting(`AWS to reset ${nameOf(vpc)}`, context, { sent: true });
      }),
  };
}
