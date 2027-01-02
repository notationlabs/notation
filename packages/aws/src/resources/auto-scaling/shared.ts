import { errorMetadata, matchError } from "@notation/blueprints-core";
import { mapToStandardError } from "src/resources/utils/errors";
import { autoScalingClient } from "./client";

/**
 * Makes a call about something in a group. Returns undefined if the group is
 * gone, for which the blueprint lists no error. So another refusal is checked
 * against the list of groups.
 */
export async function inGroup<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    const known = matchError(error);
    if (!known && errorMetadata(error)?.status === 400) {
      const exists = await groupExists(name);
      if (!exists) return undefined;
    }
    throw mapToStandardError(error, { known });
  }
}

async function groupExists(name: string): Promise<boolean> {
  try {
    const { AutoScalingGroups } =
      await autoScalingClient().describeAutoScalingGroups({
        AutoScalingGroupNames: [name],
      });
    return Boolean(
      AutoScalingGroups?.some((group) => group.AutoScalingGroupName === name),
    );
  } catch {
    // The caller then throws the error of its own call, which says more.
    return true;
  }
}
