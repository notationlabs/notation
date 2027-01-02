import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import { change } from "src/resources/utils/calls";
import { replaceTags, type Tags } from "src/resources/utils/tags";

/** Makes the tags of a resource equal to `wanted`. */
export const writeTags = (
  resourceArn: string,
  current: Tags,
  wanted: Tags = {},
): Promise<void> =>
  change(() =>
    replaceTags(current, wanted, {
      untag: (tagKeys) =>
        cloudWatchLogsClient().untagResource({ resourceArn, tagKeys }),
      tag: (tags) => cloudWatchLogsClient().tagResource({ resourceArn, tags }),
    }),
  );
