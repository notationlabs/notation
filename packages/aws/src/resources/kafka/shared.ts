import * as v from "valibot";
import {
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeClusterV2Output } from "@notation/blueprints-aws-kafka";
import { mapToStandardError } from "src/resources/utils/errors";
import { waitingLong } from "src/resources/utils/wait-long";
import { kafkaClient } from "./client";

export type LiveCluster = DescribeClusterV2Output["ClusterInfo"];

export const clusterArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:[^:]+:kafka:[^:]+:\d{12}:cluster\/.+$/,
    "Expected the ARN of an MSK cluster",
  ),
);

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Returns undefined if the cluster doesn't exist. */
export async function findCluster(
  ClusterArn: string,
): Promise<LiveCluster | undefined> {
  const kafka = kafkaClient();
  try {
    return (await kafka.describeClusterV2({ ClusterArn })).ClusterInfo;
  } catch (error) {
    const known = matchError(error, kafka.describeClusterV2);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

export async function readCluster(ClusterArn: string): Promise<LiveCluster> {
  const live = await findCluster(ClusterArn);
  if (!live) throw new ResourceNotFoundError("KafkaCluster was not found");
  return live;
}

/** Throws if the cluster failed, and waits if its state is in `changing`. */
export function checkCluster(
  live: LiveCluster,
  changing: string[],
  context: ResourceOperationContext | undefined,
): void {
  if (live.State === "FAILED") {
    const { Code, Message } = live.StateInfo as Partial<Record<string, string>>;
    throw new Error(
      `The MSK cluster ${live.ClusterName} has the state FAILED. ${Code ?? "MSK gives no reason"}${Message ? `: ${Message}` : ""}. Check the cluster in the MSK console before you deploy again.`,
    );
  }
  if (changing.includes(live.State)) {
    throw waitingLong(
      `the cluster ${live.ClusterName}, which is ${live.State}`,
      context,
    );
  }
}
