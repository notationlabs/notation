import { matchError } from "@notation/blueprints-core";
import { guardDutyClient } from "src/resources/guardduty/client";
import { change } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { resourceArn } from "src/resources/utils/resource-arn";
import { replaceTags, tagsOfMap, type Tags } from "src/resources/utils/tags";

/**
 * Makes a call about one resource. Returns undefined if the resource is gone.
 *
 * AWS doesn't document how GuardDuty reports a missing detector or filter, only
 * that it answers a wrong request with BadRequestException. So after that
 * answer, `exists` looks in the list whether the resource is there.
 */
export async function ifPresent<T>(
  call: () => Promise<T>,
  exists: () => Promise<boolean>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return undefined;
    if (known?.code === "BadRequestException" && !(await exists())) {
      return undefined;
    }
    throw mapToStandardError(error, { known });
  }
}

/** Returns the detectors of the account in this region. AWS allows one. */
export async function listDetectors(): Promise<string[]> {
  const ids: string[] = [];
  let NextToken: string | undefined;
  do {
    const page = await change(() =>
      guardDutyClient().listDetectors({ NextToken }),
    );
    ids.push(...(page.DetectorIds ?? []));
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  return ids;
}

export const detectorExists = async (id: string): Promise<boolean> =>
  (await listDetectors()).includes(id);

export async function filterExists(
  DetectorId: string,
  name: string,
): Promise<boolean> {
  const found = await ifPresent(
    () =>
      findEntry(
        async (NextToken) => {
          const page = await guardDutyClient().listFilters({
            DetectorId,
            NextToken,
          });
          return { entries: page.FilterNames, next: page.NextToken };
        },
        (entry) => [entry],
        [name],
      ),
    () => detectorExists(DetectorId),
  );
  return found !== undefined;
}

const ARN = "arn:{partition}:guardduty:{region}:{account}:";

/** The ARNs that the Service Authorization Reference of GuardDuty lists. */
export const detectorArn = (DetectorId: string) =>
  resourceArn(`${ARN}detector/{DetectorId}`, { DetectorId });

export const filterArn = (DetectorId: string, Name: string) =>
  resourceArn(`${ARN}detector/{DetectorId}/filter/{Name}`, {
    DetectorId,
    Name,
  });

export const planArn = (MalwareProtectionPlanId: string) =>
  resourceArn(`${ARN}malware-protection-plan/{MalwareProtectionPlanId}`, {
    MalwareProtectionPlanId,
  });

export async function setTags(
  ResourceArn: string,
  live: Record<string, string> | undefined,
  wanted: Tags,
): Promise<void> {
  const client = guardDutyClient();
  await change(() =>
    replaceTags(tagsOfMap(live), wanted, {
      untag: (TagKeys) => client.untagResource({ ResourceArn, TagKeys }),
      tag: (tags) => client.tagResource({ ResourceArn, Tags: tags }),
    }),
  );
}
