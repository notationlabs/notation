import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeClusterOutput,
  ListClustersOutput,
} from "@notation/blueprints-aws-emr";
import { mapToStandardError } from "src/resources/utils/errors";
import { emrClient } from "./client";

export type LiveCluster = DescribeClusterOutput["Cluster"];
type ListedCluster = ListClustersOutput["Clusters"][number];

/** EMR accepts most characters in a name, but no control characters. */
export const emrName = (maxLength: number) =>
  v.pipe(
    v.string(),
    v.minLength(1),
    v.maxLength(maxLength),
    v.regex(
      /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/,
      "Expected no control characters",
    ),
  );

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Calls `page` for each page of a list, until `find` returns an entry. */
export async function findInPages<T>(
  page: (Marker: string | undefined) => Promise<{
    entries: T[] | undefined;
    Marker?: string;
  }>,
  matches: (entry: T) => boolean,
): Promise<T | undefined> {
  const markers = new Set<string>();
  let Marker: string | undefined;
  do {
    const output = await page(Marker);
    const found = output.entries?.find(matches);
    if (found) return found;
    Marker = output.Marker || undefined;
    if (Marker && markers.has(Marker)) {
      throw new Error("The list returned the same page again");
    }
    if (Marker) markers.add(Marker);
  } while (Marker);
  return undefined;
}

/** Finds a cluster that hasn't terminated. */
export async function findActive(
  matches: (cluster: ListedCluster) => boolean,
): Promise<ListedCluster | undefined> {
  const emr = emrClient();
  try {
    return await findInPages(async (Marker) => {
      const output = await emr.listClusters({
        ClusterStates: [
          "STARTING",
          "BOOTSTRAPPING",
          "RUNNING",
          "WAITING",
          "TERMINATING",
        ],
        Marker,
      });
      return { entries: output.Clusters, Marker: output.Marker };
    }, matches);
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, emr.listClusters),
    });
  }
}

/**
 * Returns undefined if EMR no longer knows the cluster. EMR has no error for
 * this. It answers as it does for any wrong input, so the list of the clusters
 * that still exist confirms it.
 */
export async function findCluster(
  ClusterId: string,
): Promise<LiveCluster | undefined> {
  const emr = emrClient();
  try {
    return (await emr.describeCluster({ ClusterId })).Cluster;
  } catch (error) {
    const known = matchError(error, emr.describeCluster);
    if (
      known?.code === "InvalidRequestException" &&
      !(await findActive((cluster) => cluster.Id === ClusterId))
    ) {
      return undefined;
    }
    throw mapToStandardError(error, { known });
  }
}

/** Whether the cluster has lost its instances and can't start again. */
export const isTerminated = (cluster: LiveCluster | undefined) =>
  !cluster ||
  cluster.Status.State === "TERMINATED" ||
  cluster.Status.State === "TERMINATED_WITH_ERRORS";
