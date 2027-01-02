// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { GetEnabledStandardsOutput } from "@notation/blueprints-aws-securityhub";
import { securityHubClient } from "src/resources/securityhub/client";
import { orMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { keepContext, waiting } from "src/resources/utils/wait";
import { allEntries, isMissing } from "./shared";

const NAME = "SecurityHubStandard";

export type SecurityHubStandardKey = {
  StandardsSubscriptionArn: string;
};

export type SecurityHubStandardCreateParams = {
  StandardsArn: string;
  StandardsInput?: Record<string, string>;
};

export type SecurityHubStandardSchema = {
  Key: SecurityHubStandardKey;
  CreateParams: SecurityHubStandardCreateParams;
  UpdateParams: {};
  ReadResult: {};
};

const securityHubStandard = resource<SecurityHubStandardSchema>({
  type: "aws/securityhub/SecurityHubStandard",
  provider: "@notation/aws/resources/securityhub",
  deletes: "the checks of the standard and the settings of its controls",
  untested: true,
  readLagsCreate: true,
});

const fixed = (name: string) => () =>
  `AWS can't change ${name} of a standard that is on. Set it back, or declare the other standard with another resource ID and remove this one.`;

const securityHubStandardItems = {
  /** The ARN that Security Hub CSPM gives the standard once it is on. */
  StandardsSubscriptionArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The ARN of the standard, which `aws securityhub describe-standards` lists.
   *
   * Constraint: matching \S
   */
  StandardsArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.regex(/\S/)),
    rejectReplace: fixed("StandardsArn"),
  },
  /** The input of the standard, by name. It must not contain secrets. */
  StandardsInput: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.record(v.string(), v.string()),
    rejectReplace: fixed("StandardsInput"),
  },
} as const;

type Subscription = NonNullable<
  GetEnabledStandardsOutput["StandardsSubscriptions"]
>[number];

/** How often the state before a delete can still show after it. */
const STALE_READS = 5;

/**
 * Untested. Replacement is disabled. Turns on a security standard of Security
 * Hub CSPM for the account in this region. Deploy looks for the standard before
 * it turns it on, and refuses one that is on already. If someone else turns it
 * on between the two calls, deploy takes it over.
 *
 * Follows the blueprint `aws/securityhub/standard` at version 1.0.0.
 */
export const SecurityHubStandard = refuseCredentials(
  securityHubStandard.defineSchema(securityHubStandardItems).defineOperations({
    create: async (params) => {
      const enabled = (await orMissing(listStandards())) ?? [];
      if (enabled.some((entry) => entry.StandardsArn === params.StandardsArn)) {
        throw new Error(
          `Refusing to take over the standard ${params.StandardsArn}, which is already on. AWS turns on its default standards with Security Hub CSPM, unless EnableDefaultStandards of the hub is false. An interrupted deploy can also have turned it on. Turn it off and deploy again, or remove it from your code.`,
        );
      }
      let output;
      try {
        output = await securityHubClient().batchEnableStandards({
          StandardsSubscriptionRequests: [
            {
              StandardsArn: params.StandardsArn,
              StandardsInput: params.StandardsInput,
            },
          ],
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      const created = output.StandardsSubscriptions?.find(
        (entry) => entry.StandardsArn === params.StandardsArn,
      );
      if (!created?.StandardsSubscriptionArn) {
        throw new Error(
          `BatchEnableStandards returned no subscription for ${params.StandardsArn}. Check in Security Hub CSPM whether the standard is on before you deploy again.`,
        );
      }
      return { StandardsSubscriptionArn: created.StandardsSubscriptionArn };
    },

    // The params can't change, so a read only checks that the standard works.
    read: async (key, context) => {
      const live = await readStandard(key);
      const state = live.StandardsStatus;
      if (state === "PENDING" || state === "DELETING") {
        throw waiting(`${nameOf(key)}, which is ${state}`, context);
      }
      if (state === "INCOMPLETE" || state === "FAILED") {
        throw failure(key, live);
      }
      return { ...key };
    },

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(readStandard(key));
        if (!live) return;
        const reads = Number(context?.reads ?? 0);
        if (context?.deleting) {
          if (live.StandardsStatus === "FAILED" && reads >= STALE_READS) {
            throw failure(key, live);
          }
        } else if (live.StandardsStatus !== "DELETING") {
          await disable(key);
        }
        throw waiting(`Security Hub CSPM to turn off ${nameOf(key)}`, context, {
          deleting: true,
          reads: reads + 1,
        });
      }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? `Replacing this ${NAME} would turn off its checks and delete the settings of its controls.`
        : undefined,
  }),
  {
    reason:
      "Security Hub CSPM returns StandardsInput as plain text, and Notation would store the secret in its state.",
  },
);

export type SecurityHubStandardInstance = InstanceType<
  typeof SecurityHubStandard
>;

const nameOf = ({ StandardsSubscriptionArn }: SecurityHubStandardKey) =>
  `the standard ${StandardsSubscriptionArn}`;

const listStandards = (): Promise<Subscription[]> =>
  allEntries(NAME, async (NextToken) => {
    const page = await securityHubClient().getEnabledStandards({ NextToken });
    return { entries: page.StandardsSubscriptions, next: page.NextToken };
  });

// Looks in the whole list, because AWS doesn't document the answer to a
// request for a standard that is off.
async function readStandard(
  key: SecurityHubStandardKey,
): Promise<Subscription> {
  const live = (await listStandards()).find(
    (entry) => entry.StandardsSubscriptionArn === key.StandardsSubscriptionArn,
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

const failure = (key: SecurityHubStandardKey, live: Subscription) =>
  new Error(
    `Security Hub CSPM reports ${live.StandardsStatus} for ${nameOf(key)}. The reason is ${live.StandardsStatusReason?.StatusReasonCode ?? "not given"}. Most standards need a configuration recorder of AWS Config. Fix the cause, then run the command again.`,
  );

async function disable(key: SecurityHubStandardKey): Promise<void> {
  try {
    await securityHubClient().batchDisableStandards({
      StandardsSubscriptionArns: [key.StandardsSubscriptionArn],
    });
  } catch (error) {
    if (!isMissing(error)) throw mapToStandardError(error);
  }
}
