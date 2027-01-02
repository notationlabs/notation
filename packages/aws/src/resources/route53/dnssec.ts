import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { GetDNSSECOutput } from "@notation/blueprints-aws-route53";
import * as v from "valibot";
import { mapToStandardError } from "src/resources/utils/errors";
import { waiting } from "src/resources/utils/wait";
import { amazonRoute53Client } from "./client";

// What AmazonRoute53KeySigningKey and AmazonRoute53DNSSEC share.

export const hostedZoneId = v.pipe(
  v.string(),
  v.regex(
    /^[A-Z0-9]{1,32}$/,
    "Expected the ID of a hosted zone without /hostedzone/",
  ),
);

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const codeOf = (error: unknown) => errorMetadata(error)?.code;

/** Returns undefined when the hosted zone doesn't exist. */
export async function findDNSSEC(
  HostedZoneId: string,
): Promise<GetDNSSECOutput | undefined> {
  const route53 = amazonRoute53Client();
  try {
    return await route53.getDNSSEC({ HostedZoneId });
  } catch (error) {
    const known = matchError(error, route53.getDNSSEC);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

export async function readDNSSEC(
  HostedZoneId: string,
): Promise<GetDNSSECOutput> {
  const live = await findDNSSEC(HostedZoneId);
  if (!live) {
    throw new ResourceNotFoundError(
      `The hosted zone ${HostedZoneId} was not found`,
    );
  }
  return live;
}

/** Waits until all name servers of Route 53 have a change. */
export async function checkChange(
  changeId: string,
  what: string,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const route53 = amazonRoute53Client();
  let status: string;
  try {
    ({
      ChangeInfo: { Status: status },
    } = await route53.getChange({ Id: changeId }));
  } catch (error) {
    throw mapToStandardError(error);
  }
  if (status !== "INSYNC") {
    throw waiting(`Route 53 to ${what}`, context, { changeId });
  }
}

/** `GetChange` takes the ID without the prefix that Route 53 can return. */
export const changeIdOf = (output: { ChangeInfo: { Id: string } }) =>
  output.ChangeInfo.Id.replace(/^\/change\//, "");

/** What to do when the parent zone still trusts the key. */
export const DS_RECORD =
  "Remove the DS record of the domain at its registrar or in the parent zone first. Then wait until its TTL is over, because resolvers that still have it would refuse every answer of the zone.";
