// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { tagList } from "src/resources/utils/tags";
import { cloudMapClient } from "./client";
import {
  deleteNamespace,
  namespaceItems,
  namespaceTaken,
  readNamespace,
  updateNamespaceTags,
  type NamespaceKey,
  type NamespaceReadResult,
  type NamespaceUpdateParams,
} from "./namespace";
import {
  change,
  changeWithOperation,
  createWithOperation,
  newNamespaceId,
} from "./shared";

const NAME = "CloudMapHttpNamespace";

export type CloudMapHttpNamespaceSchema = {
  Key: NamespaceKey;
  CreateParams: NamespaceUpdateParams & { Name: string };
  UpdateParams: NamespaceUpdateParams;
  ReadResult: NamespaceReadResult;
};

const cloudMapHttpNamespace = resource<CloudMapHttpNamespaceSchema>({
  type: "aws/servicediscovery/CloudMapHttpNamespace",
  provider: "@notation/aws/resources/servicediscovery",
  // Cloud Map deletes only a namespace without services.
  deletes: false,
  untested: true,
  readLagsCreate: true,
});

/**
 * Untested. Replacement is disabled. A Cloud Map namespace whose services are
 * found through the API, and not through DNS. Deploy refuses a name that is
 * taken.
 *
 * Follows the blueprint `aws/servicediscovery/http-namespace` at version 1.0.0.
 */
export const CloudMapHttpNamespace = cloudMapHttpNamespace
  .defineSchema({
    ...namespaceItems,
    /** Up to 1024 visible ASCII characters, without spaces. */
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^(?!arn:)[!-~]{1,1024}$/,
          "Expected 1 to 1024 visible ASCII characters without spaces, not starting with arn:",
        ),
      ),
    },
  } as const)
  .defineOperations({
    create: async ({ Name, Description, Tags }, context) => {
      const operation = await createWithOperation(
        `the namespace ${Name}`,
        context,
        (CreatorRequestId) =>
          cloudMapClient().createHttpNamespace({
            Name,
            CreatorRequestId,
            Description,
            Tags: tagList(Tags, "Key", "Value"),
          }),
        namespaceTaken(Name),
      );
      return { Id: newNamespaceId(operation) };
    },

    read: async (key) => (await readNamespace(NAME, key)).namespace,

    update: async (key, patch, params, _state, context) => {
      await updateNamespaceTags(NAME, key, patch, params, context);
      if (!("Description" in patch)) return;
      await changeWithOperation("the update of the namespace", context, () =>
        change(() =>
          cloudMapClient().updateHttpNamespace({
            Id: key.Id,
            Namespace: { Description: params.Description ?? "" },
          }),
        ),
      );
    },

    delete: (key, _state, context) => deleteNamespace(key, context),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this namespace would give it another ID, and Cloud Map deletes a namespace only when it has no services. Declare another namespace with another ID, move the services, then remove this one."
        : undefined,
  });

export type CloudMapHttpNamespaceInstance = InstanceType<
  typeof CloudMapHttpNamespace
>;
