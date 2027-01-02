// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import type { DescribeConfigurationSetOutput } from "@notation/blueprints-aws-ses";
import {
  onlyDeclared,
  removedMember,
} from "src/resources/utils/declared-members";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { sesCalls, takenMessage } from "./calls";
import { sesClient } from "./client";

const values = (
  await optionalPackage(
    "ses",
    () => import("@notation/blueprints-aws-ses/configuration-set"),
  )
).values;

const NAME = "SESConfigurationSet";

const deliveryOptions = v.strictObject({
  /** `Require` delivers only over an encrypted connection. */
  TlsPolicy: v.picklist(values["DeliveryOptions.TlsPolicy"]),
});
const reputationOptions = v.strictObject({
  /** Whether your app can send email with the set. */
  SendingEnabled: v.optional(v.boolean()),
  /** Whether CloudWatch gets the bounce and complaint rates of the set. */
  ReputationMetricsEnabled: v.optional(v.boolean()),
});

export type SESConfigurationSetKey = { Name: string };

export type SESConfigurationSetUpdateParams = {
  DeliveryOptions?: v.InferOutput<typeof deliveryOptions>;
  ReputationOptions?: v.InferOutput<typeof reputationOptions>;
};

export type SESConfigurationSetCreateParams = SESConfigurationSetKey &
  SESConfigurationSetUpdateParams;

export type SESConfigurationSetSchema = {
  Key: SESConfigurationSetKey;
  CreateParams: SESConfigurationSetCreateParams;
  UpdateParams: SESConfigurationSetUpdateParams;
  ReadResult: {};
};

const sesConfigurationSet = resource<SESConfigurationSetSchema>({
  type: "aws/ses/SESConfigurationSet",
  provider: "@notation/aws/resources/ses",
  deletes: "event destinations and tracking domain",
  untested: true,
  requireCreateResult: true,
});

/**
 * Untested. Replacement is disabled. The settings for the emails that name this
 * set, with version 1 of the SES API. Deploy leaves each setting alone that the
 * config never had, and refuses to remove one. Create fails if the account
 * already has a set with the name in the region.
 *
 * Follows the blueprint `aws/ses/configuration-set` at version 1.0.0.
 */
export const SESConfigurationSet = sesConfigurationSet
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[A-Za-z0-9_-]{1,64}$/,
          "Expected 1 to 64 letters, digits, hyphens and underscores",
        ),
      ),
    },
    DeliveryOptions: {
      propertyType: "param",
      presence: "optional",
      value: deliveryOptions,
    },
    ReputationOptions: {
      propertyType: "param",
      presence: "optional",
      value: reputationOptions,
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { Name } = params;
      if (!createdKey(context)) {
        await sesCalls.create(
          () =>
            sesClient().createConfigurationSet({ ConfigurationSet: { Name } }),
          takenMessage(`The configuration set ${Name}`, "in this region"),
        );
      }
      // The create takes only the name.
      if (params.DeliveryOptions || params.ReputationOptions) {
        await finishCreate(NAME, Name, context, () =>
          putSettings(Name, params),
        );
      }
    },

    read: async ({ Name }, _context, params) => {
      checkCreated(NAME, Name);
      const live = settingsOf(await readSet(Name));
      return {
        Name,
        ...(params?.DeliveryOptions && {
          DeliveryOptions: live.DeliveryOptions,
        }),
        ...(params?.ReputationOptions && {
          ReputationOptions: onlyDeclared(
            live.ReputationOptions,
            params.ReputationOptions,
          ),
        }),
      };
    },

    update: ({ Name }, _patch, params) => putSettings(Name, params),

    delete: async ({ Name }) => {
      await sesCalls.remove(
        () =>
          sesClient().deleteConfigurationSet({ ConfigurationSetName: Name }),
        "",
      );
    },

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedMember(previous, desired);
      return removed
        ? `Notation can't tell which value ${removed} had before. Set the value that you want instead of removing it.`
        : undefined;
    },
  });

export type SESConfigurationSetInstance = InstanceType<
  typeof SESConfigurationSet
>;

/** The live settings, with what SES does for a set that never had them. */
const settingsOf = (live: DescribeConfigurationSetOutput) => ({
  DeliveryOptions: { TlsPolicy: live.DeliveryOptions?.TlsPolicy ?? "Optional" },
  ReputationOptions: {
    SendingEnabled: live.ReputationOptions?.SendingEnabled ?? true,
    ReputationMetricsEnabled:
      live.ReputationOptions?.ReputationMetricsEnabled ?? false,
  },
});

const readSet = (ConfigurationSetName: string) =>
  sesCalls.read(NAME, () =>
    sesClient().describeConfigurationSet({
      ConfigurationSetName,
      ConfigurationSetAttributeNames: ["deliveryOptions", "reputationOptions"],
    }),
  );

/** Makes the call of each setting of the config that SES doesn't have yet. */
async function putSettings(
  ConfigurationSetName: string,
  params: SESConfigurationSetUpdateParams,
): Promise<void> {
  const ses = sesClient();
  const live = settingsOf(await readSet(ConfigurationSetName));
  const { DeliveryOptions } = params;
  if (
    DeliveryOptions &&
    DeliveryOptions.TlsPolicy !== live.DeliveryOptions.TlsPolicy
  ) {
    await sesCalls.change(() =>
      ses.putConfigurationSetDeliveryOptions({
        ConfigurationSetName,
        DeliveryOptions,
      }),
    );
  }
  const { ReputationMetricsEnabled: metrics, SendingEnabled: sending } =
    params.ReputationOptions ?? {};
  if (
    metrics !== undefined &&
    metrics !== live.ReputationOptions.ReputationMetricsEnabled
  ) {
    await sesCalls.change(() =>
      ses.updateConfigurationSetReputationMetricsEnabled({
        ConfigurationSetName,
        Enabled: metrics,
      }),
    );
  }
  if (
    sending !== undefined &&
    sending !== live.ReputationOptions.SendingEnabled
  ) {
    await sesCalls.change(() =>
      ses.updateConfigurationSetSendingEnabled({
        ConfigurationSetName,
        Enabled: sending,
      }),
    );
  }
}
