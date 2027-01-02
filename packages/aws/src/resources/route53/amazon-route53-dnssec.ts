// Checking level: untested
import { resource, ResourceDeletionRefusedError } from "@notation/resource";
import * as v from "valibot";
import { mapToStandardError } from "src/resources/utils/errors";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { AmazonRoute53HostedZone } from "./amazon-route53-hosted-zone";
import { AmazonRoute53KeySigningKey } from "./amazon-route53-key-signing-key";
import { amazonRoute53Client } from "./client";
import {
  changeIdOf,
  checkChange,
  codeOf,
  DS_RECORD,
  findDNSSEC,
  hostedZoneId,
  messageOf,
  readDNSSEC,
} from "./dnssec";

export type AmazonRoute53DNSSECKey = { HostedZoneId: string };

export type AmazonRoute53DNSSECUpdateParams = {
  ServeSignature?: "SIGNING" | "NOT_SIGNING";
};

export type AmazonRoute53DNSSECSchema = {
  Key: AmazonRoute53DNSSECKey;
  CreateParams: AmazonRoute53DNSSECKey & AmazonRoute53DNSSECUpdateParams;
  UpdateParams: AmazonRoute53DNSSECUpdateParams;
  ReadResult: {};
};

const amazonRoute53DNSSEC = resource<AmazonRoute53DNSSECSchema>({
  type: "aws/route53/AmazonRoute53DNSSEC",
  provider: "@notation/aws/resources/route53",
  // A delete is possible only after the signing is off.
  deletes: false,
  untested: true,
  // Route 53 doesn't delete a zone that is signing, nor its only active key.
  blocksDeleteOf: [
    AmazonRoute53HostedZone.type,
    AmazonRoute53KeySigningKey.type,
  ],
});

const amazonRoute53DNSSECSchema = amazonRoute53DNSSEC.defineSchema({
  HostedZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: hostedZoneId,
    rejectReplace: () =>
      "The signing belongs to one hosted zone. Declare another resource with its own ID for the other zone.",
  },
  /**
   * Whether Route 53 signs the answers of the zone. Remove the DS record at the
   * parent and wait for its TTL before you set `NOT_SIGNING`.
   */
  ServeSignature: {
    propertyType: "param",
    presence: "optional",
    default: "SIGNING",
    value: v.picklist(["SIGNING", "NOT_SIGNING"]),
  },
} as const);

/**
 * Untested. Replacement is disabled. The DNSSEC signing of a public hosted
 * zone. Deploy takes over signing that is already on. It deletes the resource
 * only after `ServeSignature` was `NOT_SIGNING`, because turning off the
 * signing too early makes the domain unreachable.
 *
 * Follows the blueprint `aws/route53/dnssec` at version 1.0.1.
 */
export const AmazonRoute53DNSSEC = amazonRoute53DNSSECSchema.defineOperations({
  // A zone has one setting, so this can repeat what an earlier attempt did.
  create: async (params, context) => {
    const { HostedZoneId, ServeSignature = "SIGNING" } = params;
    const zone = await findDNSSEC(HostedZoneId);
    if (!zone) throw new Error(`No hosted zone has the ID ${HostedZoneId}.`);
    const live = zone.Status?.ServeSignature;
    if (ServeSignature === "NOT_SIGNING" && live !== "NOT_SIGNING") {
      throw new Error(
        `Refusing to turn off the DNSSEC signing of the hosted zone ${HostedZoneId}, which someone else turned on. Deploy this resource with ServeSignature set to SIGNING first. ${DS_RECORD} Then set NOT_SIGNING.`,
      );
    }
    await setSigning(HostedZoneId, ServeSignature, context);
  },

  read: async ({ HostedZoneId }, context) => {
    const { Status } = await readDNSSEC(HostedZoneId);
    checkState(
      nameOf(HostedZoneId),
      Status?.ServeSignature,
      { changing: ["DELETING"], failed: [] },
      context,
    );
    return {
      HostedZoneId,
      // Signing that needs attention has another status than config, so the
      // update reports it.
      ServeSignature:
        Status?.ServeSignature as AmazonRoute53DNSSECUpdateParams["ServeSignature"],
    };
  },

  update: async ({ HostedZoneId }, patch, params, _state, context) => {
    if (!("ServeSignature" in patch)) return;
    await setSigning(HostedZoneId, params.ServeSignature ?? "SIGNING", context);
  },

  // Reads the zone itself, because the state can be older than the signing.
  delete: async ({ HostedZoneId }, _state, context) => {
    const live = (await findDNSSEC(HostedZoneId))?.Status;
    if (!live || live.ServeSignature === "NOT_SIGNING") return;
    if (live.ServeSignature === "DELETING") {
      throw waiting(`Route 53 to turn off ${nameOf(HostedZoneId)}`, context);
    }
    throw new ResourceDeletionRefusedError(
      `Refusing to turn off ${nameOf(HostedZoneId)}. ${DS_RECORD} ${THEN}`,
    );
  },

  rejectChange: (previous, desired) =>
    !desired && previous.ServeSignature !== "NOT_SIGNING"
      ? `Turning off the DNSSEC signing too early makes the domain unreachable. ${DS_RECORD} ${THEN}`
      : undefined,
});

export type AmazonRoute53DNSSECInstance = InstanceType<
  typeof AmazonRoute53DNSSEC
>;

const THEN =
  "After that, set ServeSignature to NOT_SIGNING and deploy, and then remove this resource.";

const nameOf = (HostedZoneId: string) =>
  `the DNSSEC signing of the hosted zone ${HostedZoneId}`;

/** Turns the signing on or off, and waits until every name server has it. */
const setSigning = (
  HostedZoneId: string,
  wanted: "SIGNING" | "NOT_SIGNING",
  context: Parameters<typeof waiting>[1],
): Promise<void> =>
  keepContext(context, async () => {
    const on = wanted === "SIGNING";
    const change = `turn ${on ? "on" : "off"} ${nameOf(HostedZoneId)}`;
    if (typeof context?.changeId === "string") {
      await checkChange(context.changeId, change, context);
    }
    const { Status: live } = await readDNSSEC(HostedZoneId);
    if (live?.ServeSignature === wanted) return;
    if (live?.ServeSignature === "DELETING" || context?.changeId) {
      checkNotBroken(HostedZoneId, live);
      throw waiting(`Route 53 to ${change}`, context);
    }
    // Turning the signing off is also the way out of a broken state.
    if (on) checkNotBroken(HostedZoneId, live);
    throw waiting(`Route 53 to ${change}`, context, {
      changeId: await send(HostedZoneId, on),
    });
  });

function checkNotBroken(
  HostedZoneId: string,
  live: { ServeSignature?: string; StatusMessage?: string } | undefined,
): void {
  const state = live?.ServeSignature;
  if (state !== "ACTION_NEEDED" && state !== "INTERNAL_FAILURE") return;
  throw new Error(
    `Route 53 reports ${state} for ${nameOf(HostedZoneId)}. ${live?.StatusMessage ?? ""} Check that the KMS keys of its key-signing keys are enabled and that their policies let dnssec-route53.amazonaws.com use them. Then repair the signing in Route 53 and deploy again.`,
  );
}

async function send(HostedZoneId: string, on: boolean): Promise<string> {
  const route53 = amazonRoute53Client();
  try {
    return changeIdOf(
      on
        ? await route53.enableHostedZoneDNSSEC({ HostedZoneId })
        : await route53.disableHostedZoneDNSSEC({ HostedZoneId }),
    );
  } catch (error) {
    const advice = ADVICE[codeOf(error) ?? ""];
    if (advice) {
      throw new Error(
        `Route 53 can't turn ${on ? "on" : "off"} ${nameOf(HostedZoneId)}: ${messageOf(error)} ${advice}`,
        { cause: error },
      );
    }
    throw mapToStandardError(error);
  }
}

const ADVICE: Record<string, string> = {
  KeySigningKeyInParentDSRecord: DS_RECORD,
  KeySigningKeyWithActiveStatusNotFound:
    "Declare an AmazonRoute53KeySigningKey, and take the HostedZoneId of this resource from it, so that deploy creates the key first.",
  HostedZonePartiallyDelegated:
    "Set the name servers of the zone at the registrar, and only those.",
};
