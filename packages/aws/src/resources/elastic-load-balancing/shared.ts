import { matchError } from "@notation/blueprints-core";
import type { DescribeLoadBalancersOutput } from "@notation/blueprints-aws-elastic-load-balancing";
import {
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { elasticLoadBalancingClient } from "src/resources/elastic-load-balancing/client";
import { readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { waiting } from "src/resources/utils/wait";

export type LiveLoadBalancer =
  DescribeLoadBalancersOutput["LoadBalancerDescriptions"][number];

/**
 * Reads a load balancer. The same answer has its listeners, its server ports
 * and its instances. `name` is the resource that is missing without it.
 */
export async function describeLoadBalancer(
  name: string,
  LoadBalancerName: string,
): Promise<LiveLoadBalancer> {
  const live = await readOrMissing(name, () =>
    findEntry(
      async (Marker) => {
        const page = await elasticLoadBalancingClient().describeLoadBalancers({
          LoadBalancerNames: [LoadBalancerName],
          Marker,
        });
        return {
          entries: page.LoadBalancerDescriptions,
          next: page.NextMarker,
        };
      },
      (entry) => [entry.LoadBalancerName],
      [LoadBalancerName],
    ),
  );
  if (!live) throw new ResourceNotFoundError(`${name} was not found`);
  return live;
}

/** Reads the load balancer that a new resource needs, which has to exist. */
export async function describeParent(
  LoadBalancerName: string,
): Promise<LiveLoadBalancer> {
  try {
    return await describeLoadBalancer(
      `The load balancer ${LoadBalancerName}`,
      LoadBalancerName,
    );
  } catch (error) {
    if (!ResourceNotFoundError.is(error)) throw error;
    // A create that throws this error would look like a resource that is gone.
    throw new Error(error.message, { cause: error });
  }
}

const MISSING_CERTIFICATE = "CertificateNotFoundException";

/**
 * Whether AWS might find the certificate later. One that was just uploaded to
 * IAM can take a moment to appear.
 */
export const certificateMayAppear = (
  error: unknown,
  context: ResourceOperationContext | undefined,
) =>
  matchError(error)?.code === MISSING_CERTIFICATE &&
  Number(context?.waits ?? 0) < 5;

/**
 * Returns the error to throw for an error of a call that creates something. A
 * conflict gets the message `taken` and stays a plain error, so that deploy
 * never takes over a resource.
 */
export function createError(
  error: unknown,
  context: ResourceOperationContext | undefined,
  taken: string,
): unknown {
  const known = matchError(error);
  if (known?.kind === "already exists") {
    return new Error(taken, { cause: error });
  }
  if (certificateMayAppear(error, context)) {
    return waiting("AWS to find the certificate", context);
  }
  return mapToStandardCreateError(error, { known });
}

/** Makes a call that sets a certificate, and waits for a new certificate. */
export async function changeCertificate(
  context: ResourceOperationContext | undefined,
  call: () => Promise<unknown>,
): Promise<void> {
  try {
    await call();
  } catch (error) {
    throw certificateMayAppear(error, context)
      ? waiting("AWS to find the certificate", context)
      : mapToStandardError(error);
  }
}

/**
 * Makes the calls that configure a new resource. AWS can take a moment to find
 * it, or a policy that it needs, so a missing one is final only after a while.
 */
export async function whileNew(
  context: ResourceOperationContext | undefined,
  calls: () => Promise<unknown>,
): Promise<void> {
  try {
    await calls();
  } catch (error) {
    throw matchError(error)?.kind === "not found" &&
      Number(context?.waits ?? 0) < 5
      ? waiting("AWS to find the new resource", context)
      : error;
  }
}
