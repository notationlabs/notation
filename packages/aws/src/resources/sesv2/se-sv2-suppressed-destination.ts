// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { orMissing, readOrMissing, remove } from "src/resources/utils/calls";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
} from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import { seSv2Client } from "./client";

const NAME = "SESv2SuppressedDestination";

/** How often the create sends its call again after a lost answer. */
const RESENDS = 5;

const REASONS = ["BOUNCE", "COMPLAINT"] as const;

export type SESv2SuppressedDestinationKey = {
  EmailAddress: string;
  TenantName?: string;
};

export type SESv2SuppressedDestinationSchema = {
  Key: SESv2SuppressedDestinationKey;
  CreateParams: SESv2SuppressedDestinationKey & {
    Reason: (typeof REASONS)[number];
  };
  UpdateParams: {};
  ReadResult: {};
};

const fixed = (name: string) => () =>
  `Notation can't change ${name} of a suppressed address. Set it back. To change it, remove the resource and deploy, then add it again with the new value. SES can send to the address in between.`;

const suppressedDestination = resource<SESv2SuppressedDestinationSchema>({
  type: "aws/sesv2/SESv2SuppressedDestination",
  provider: "@notation/aws/resources/sesv2",
  deletes: false,
  untested: true,
  requireCreateResult: true,
});

/**
 * Untested. Replacement is disabled. An address on the suppression list of the
 * account or of a tenant, to which SES sends nothing. Create fails if the
 * address is already on the list, and deploy doesn't take it over. If SES or
 * someone else adds it between the read and the create, deploy overwrites it.
 *
 * Delete refuses an address for which SES has recorded a bounce or a complaint
 * of an email since then.
 *
 * Follows the blueprint `aws/sesv2/suppressed-destination` at version 1.0.0.
 */
export const SESv2SuppressedDestination = suppressedDestination
  .defineSchema({
    /**
     * The address, in lowercase. SES finds an entry only by its exact case, but
     * blocks the address in every case.
     */
    EmailAddress: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[^\s@A-Z]+@[^\s@A-Z]+$/,
          "Expected an email address in lowercase",
        ),
      ),
      rejectReplace: fixed("EmailAddress"),
    },
    /** The tenant whose list to use. Without it, that of the account. */
    TenantName: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      secondaryKey: true,
      default: "",
      value: v.string(),
      rejectReplace: fixed("TenantName"),
    },
    Reason: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.picklist(REASONS),
      rejectReplace: fixed("Reason"),
    },
  } as const)
  .defineOperations({
    create: ({ Reason, ...key }, context) =>
      keepContext(context, async () => {
        if (!context?.free && (await orMissing(readEntry(key)))) {
          throw new Error(
            `The address ${key.EmailAddress} is already on ${listOf(key)}, and Notation can't confirm that this deployment added it. SES adds an address after a bounce or a complaint. If you changed the ID of the resource in your code, change it back. Otherwise, remove the resource from your code, because SES already sends nothing to the address.`,
          );
        }
        try {
          await seSv2Client().putSuppressedDestination({
            ...request(key),
            Reason,
          });
        } catch (error) {
          throw putError(error, key, context);
        }
      }),

    // The reason is left out, because SES can change it, and a difference in it
    // would ask for a replacement.
    read: async (key) => {
      await readEntry(key);
      return {
        EmailAddress: key.EmailAddress,
        TenantName: key.TenantName ?? "",
      };
    },

    delete: async (key) => {
      const live = await orMissing(readEntry(key));
      if (!live) return;
      // Create refuses an address that is on the list, so this is newer.
      if (live.Attributes?.MessageId) {
        throw new ResourceDeletionRefusedError(
          `SES has recorded a ${live.Reason === "COMPLAINT" ? "complaint" : "bounce"} for ${key.EmailAddress} since this deployment added the address to ${listOf(key)}. Without the entry, your app could send to it again. If you want that, remove the address in SES, then try again.`,
        );
      }
      await remove(() =>
        seSv2Client().deleteSuppressedDestination(request(key)),
      );
    },
  });

export type SESv2SuppressedDestinationInstance = InstanceType<
  typeof SESv2SuppressedDestination
>;

const request = ({
  EmailAddress,
  TenantName,
}: SESv2SuppressedDestinationKey) => ({
  EmailAddress,
  TenantName: TenantName || undefined,
});

const listOf = ({ TenantName }: SESv2SuppressedDestinationKey) =>
  TenantName
    ? `the suppression list of the tenant ${TenantName}`
    : "the suppression list of the account";

async function readEntry(key: SESv2SuppressedDestinationKey) {
  const { SuppressedDestination } = await readOrMissing(NAME, () =>
    seSv2Client().getSuppressedDestination(request(key)),
  );
  if (!SuppressedDestination) {
    throw new ResourceNotFoundError(`${NAME} was not found`);
  }
  return SuppressedDestination;
}

/**
 * The same put can be made again, so a lost answer doesn't fail the create. The
 * next attempt gets `free` in its context, which says that the address wasn't
 * on the list before the first put.
 */
function putError(
  error: unknown,
  { EmailAddress }: SESv2SuppressedDestinationKey,
  context: ResourceOperationContext | undefined,
): unknown {
  return awsCallMayHaveTakenEffect(error) &&
    Number(context?.waits ?? 0) < RESENDS
    ? waiting(`SES to answer for ${EmailAddress}`, context, { free: true })
    : mapToStandardCreateError(error, { known: matchError(error) });
}
