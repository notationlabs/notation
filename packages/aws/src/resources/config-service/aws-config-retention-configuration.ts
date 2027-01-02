// Checking level: untested
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
} from "@notation/resource";
import * as v from "valibot";
import { awsConfigClient } from "src/resources/config-service/client";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { oneAtATime } from "src/resources/utils/one-at-a-time";
import { readOnly } from "./shared";

type Settings = {
  RetentionPeriodInDays: number;
  DeleteOlderHistory?: boolean;
};

export type AWSConfigRetentionConfigurationSchema = {
  Key: { Name: string };
  CreateParams: Settings;
  UpdateParams: Settings;
  ReadResult: {};
};

const NAME = "AWSConfigRetentionConfiguration";

/** How long AWS Config keeps the history of an account without the setting. */
const DEFAULT_DAYS = 2557;

const awsConfigRetentionConfiguration =
  resource<AWSConfigRetentionConfigurationSchema>({
    type: "aws/config-service/AWSConfigRetentionConfiguration",
    provider: "@notation/aws/resources/config-service",
    // AWS Config then keeps the history for seven years, which is the maximum.
    deletes: false,
    untested: true,
  });

const createInTurn = oneAtATime();

/**
 * Untested. Replacement is disabled. How long AWS Config keeps the history of
 * the resources of an account in a Region, which has one such setting. AWS
 * Config deletes what is older. Create fails if the account has the setting. If
 * someone else sets it between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/retention-configuration` at version
 * 1.0.0.
 */
export const AWSConfigRetentionConfiguration = awsConfigRetentionConfiguration
  .defineSchema({
    /** The name that AWS Config gives the setting, which is `default`. */
    Name: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /**
     * For how many days AWS Config keeps the history. Deploy sets fewer than
     * 2557 days in a create, or a lower number in an update, only with
     * `DeleteOlderHistory`.
     *
     * Constraint: 30 to 2557
     */
    RetentionPeriodInDays: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(30),
        v.maxValue(DEFAULT_DAYS),
      ),
    },
    /**
     * Lets deploy shorten `RetentionPeriodInDays`, which deletes the history
     * that is older.
     */
    DeleteOlderHistory: {
      propertyType: "param",
      presence: "optional",
      value: v.boolean(),
    },
  } as const)
  .defineOperations({
    create: (params) =>
      createInTurn(async () => {
        const [existing] = (await orMissing(listRetention())) ?? [];
        if (existing) {
          throw new Error(
            `AWS Config already keeps the history for ${existing.RetentionPeriodInDays} days, and Notation can't confirm that this deployment set that. An account has one such setting in each Region. If you changed the ID of the resource in your code, change it back. Otherwise, delete the retention configuration ${existing.Name} in AWS Config and deploy again.`,
          );
        }
        const reason = shortens(DEFAULT_DAYS, params);
        if (reason) throw new Error(reason);
        let name: string | undefined;
        try {
          const output = await putRetention(params);
          name = output.RetentionConfiguration?.Name;
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        if (name) return { Name: name };
        throw new ResourceCreationUnknownError(
          "AWS Config returned no name for the retention configuration. Check it in AWS Config before you deploy again.",
        );
      }),

    read: async ({ Name }, _context, params) => {
      const live = (await readRetention(Name)).RetentionPeriodInDays;
      const wanted = params?.RetentionPeriodInDays;
      // Going back to a shorter time would delete history, so a longer one that
      // someone else set isn't a difference.
      const keepsMore = typeof wanted === "number" && live > wanted;
      return { Name, ...(!keepsMore && { RetentionPeriodInDays: live }) };
    },

    update: async ({ Name }, _patch, params, state) => {
      const live = (await orMissing(readRetention(Name)))
        ?.RetentionPeriodInDays;
      const wanted = params.RetentionPeriodInDays;
      if (live === wanted) return;
      // Only a lower number in the config asks for the loss of history.
      const isLowered = wanted < state.RetentionPeriodInDays;
      if (live !== undefined && live > wanted && !isLowered) return;
      // If someone deleted the setting, the put makes it again.
      const reason = shortens(live ?? DEFAULT_DAYS, params);
      if (reason) throw new Error(reason);
      await change(() => putRetention(params));
    },

    delete: ({ Name }) =>
      remove(() =>
        awsConfigClient().deleteRetentionConfiguration({
          RetentionConfigurationName: Name,
        }),
      ),

    rejectChange: (previous, desired) =>
      desired && !isUnknownAfterApply(desired)
        ? shortens(previous.RetentionPeriodInDays, desired)
        : undefined,
  });

export type AWSConfigRetentionConfigurationInstance = InstanceType<
  typeof AWSConfigRetentionConfiguration
>;

/** Why deploy doesn't shorten the time, which would delete history. */
const shortens = (
  before: unknown,
  { RetentionPeriodInDays: after, DeleteOlderHistory }: Settings,
): string | undefined =>
  typeof before === "number" &&
  typeof after === "number" &&
  after < before &&
  DeleteOlderHistory !== true
    ? `Lowering RetentionPeriodInDays from ${before} to ${after} days deletes all history in AWS Config that is older. Set DeleteOlderHistory to true as well if you want that.`
    : undefined;

/** AWS has at most one. Without a name, the call returns whichever there is. */
const listRetention = (names?: string[]) =>
  readOrMissing(NAME, async () => {
    const output = await awsConfigClient().describeRetentionConfigurations({
      RetentionConfigurationNames: names,
    });
    return output.RetentionConfigurations ?? [];
  });

const readRetention = (name: string) =>
  readOnly(NAME, () => listRetention([name]));

const putRetention = ({ RetentionPeriodInDays }: Settings) =>
  awsConfigClient().putRetentionConfiguration({ RetentionPeriodInDays });
