import * as v from "valibot";
import { callsByCode } from "src/resources/utils/calls-by-code";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { organizationsClient } from "./client";

// AWS's API model gives these errors the status 404, 409 or 429, but its API
// reference gives them 400.
const calls = callsByCode({
  // A closed account is what the close was for.
  AccountAlreadyClosedException: "not found",
  AccountAlreadyRegisteredException: "already exists",
  AccountNotFoundException: "not found",
  AccountNotRegisteredException: "not found",
  ConcurrentModificationException: "retry",
  ConstraintViolationException: "refused",
  DuplicatePolicyAttachmentException: "already exists",
  PolicyNotAttachedException: "not found",
  PolicyNotFoundException: "not found",
  ResourcePolicyNotFoundException: "not found",
  TargetNotFoundException: "not found",
  TooManyRequestsException: "retry",
  // It says that the caller is in no organization, such as with the wrong
  // credentials. Deploy must not take every resource for missing then.
  AWSOrganizationsNotInUseException: "refused",
});

// One by one, because bundling the types can fail on a destructured export.
export const change = calls.change;
export const create = calls.create;
export const createStatus = calls.createStatus;
export const read = calls.read;
export const remove = calls.remove;

export const accountIdValue = v.pipe(
  v.string(),
  v.regex(/^\d{12}$/, "Expected the 12 digits of an account ID"),
);

const PARENT = "r-[0-9a-z]{4,32}|ou-[0-9a-z]{4,32}-[a-z0-9]{8,32}";

/** The ID of the root or of an organizational unit. */
export const parentIdValue = v.pipe(
  v.string(),
  v.regex(
    new RegExp(`^(${PARENT})$`),
    "Expected the ID of the root, such as r-ab12, or of an organizational unit",
  ),
);

/** The ID of the root, an organizational unit or an account. */
export const targetIdValue = v.pipe(
  v.string(),
  v.regex(
    new RegExp(`^(${PARENT}|\\d{12})$`),
    "Expected the ID of the root, an organizational unit or an account",
  ),
);

// A read makes this after it has found the resource. So an error that says that
// the resource is missing must not make deploy create it again.
export const readTags = (ResourceId: string): Promise<Tags> =>
  change(() =>
    allTags(async (NextToken) => {
      const output = await organizationsClient().listTagsForResource({
        ResourceId,
        NextToken,
      });
      return {
        tags: tagsOfList(output.Tags, "Key", "Value"),
        next: output.NextToken,
      };
    }),
  );

export async function setTags(ResourceId: string, wanted: Tags): Promise<void> {
  const organizations = organizationsClient();
  const current = await readTags(ResourceId);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => organizations.untagResource({ ResourceId, TagKeys }),
      tag: (tags) =>
        organizations.tagResource({
          ResourceId,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
