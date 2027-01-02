// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetOpenIDConnectProviderOutput } from "@notation/blueprints-aws-iam";
import { tagsValue } from "src/resources/tags";
import { iamClient } from "src/resources/utils/aws-clients";
import { mapToStandardError } from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { confirmDelete, createError, readError } from "./errors";

export type IAMOpenIdConnectProviderKey = { Arn: string };

export type IAMOpenIdConnectProviderUpdateParams = {
  ClientIDList?: string[];
  ThumbprintList?: string[];
  Tags?: Tags;
};

export type IAMOpenIdConnectProviderSchema = {
  Key: IAMOpenIdConnectProviderKey;
  CreateParams: IAMOpenIdConnectProviderUpdateParams & { Url: string };
  UpdateParams: IAMOpenIdConnectProviderUpdateParams;
  ReadResult: {};
};

const iamOpenIdConnectProvider = resource<IAMOpenIdConnectProviderSchema>({
  type: "aws/iam/IAMOpenIdConnectProvider",
  provider: "@notation/aws/resources",
  deletes: false,
  readLagsCreate: true,
});

const iamOpenIdConnectProviderSchema = iamOpenIdConnectProvider.defineSchema({
  Arn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The issuer in the provider's tokens. */
  Url: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(255),
      v.regex(
        /^https:\/\/[^\s?#]+$/,
        "Expected a URL that starts with https:// and has no query",
      ),
    ),
  },
  /** The audiences that a token can be for. */
  ClientIDList: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(255))),
      v.maxLength(100),
    ),
    default: [],
  },
  /** The server certificates to trust. Without it, IAM finds one itself. */
  ThumbprintList: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^[0-9a-f]{40}$/,
            "Expected 40 digits and letters from a to f, in lower case",
          ),
        ),
      ),
      v.minLength(1),
      v.maxLength(5),
    ),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * An OpenID Connect provider whose users or workloads can assume IAM roles.
 * Create fails when the account has a provider with the URL, and deploy doesn't
 * take it over.
 *
 * Follows the blueprint `aws/iam/open-id-connect-provider` at version 1.0.0.
 */
export const IAMOpenIdConnectProvider =
  iamOpenIdConnectProviderSchema.defineOperations({
    create: async (params) => {
      try {
        const output = await iamClient().createOpenIDConnectProvider({
          Url: params.Url,
          ClientIDList: params.ClientIDList,
          ThumbprintList: params.ThumbprintList,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
        return { Arn: output.OpenIDConnectProviderArn };
      } catch (error) {
        throw createError(error);
      }
    },

    // The URL is left out, because it can't change.
    read: async ({ Arn }, _context, params) => {
      const provider = await getProvider(Arn);
      return {
        Arn,
        ClientIDList: inOrderOf(params?.ClientIDList, provider.ClientIDList),
        // Without thumbprints in config, IAM chooses them.
        ...(params?.ThumbprintList && {
          ThumbprintList: inOrderOf(
            params.ThumbprintList,
            provider.ThumbprintList,
          ),
        }),
        Tags: tagsOfList(provider.Tags, "Key", "Value"),
      };
    },

    update: async ({ Arn }, patch, params) => {
      const iam = iamClient();
      const provider = { OpenIDConnectProviderArn: Arn };
      const current = await getProvider(Arn);
      try {
        if ("ClientIDList" in patch) {
          const before = current.ClientIDList ?? [];
          const wanted = params.ClientIDList ?? [];
          // Adds first, so that an audience can move to a new ID without a gap.
          for (const ClientID of wanted) {
            if (before.includes(ClientID)) continue;
            await iam.addClientIDToOpenIDConnectProvider({
              ...provider,
              ClientID,
            });
          }
          for (const ClientID of before) {
            if (wanted.includes(ClientID)) continue;
            await iam.removeClientIDFromOpenIDConnectProvider({
              ...provider,
              ClientID,
            });
          }
        }
        // IAM can't go back to its own choice, so it keeps the thumbprints
        // that config no longer has.
        if (params.ThumbprintList && "ThumbprintList" in patch) {
          await iam.updateOpenIDConnectProviderThumbprint({
            ...provider,
            ThumbprintList: params.ThumbprintList,
          });
        }
        if ("Tags" in patch) {
          await replaceTags(
            tagsOfList(current.Tags, "Key", "Value"),
            params.Tags ?? {},
            {
              untag: (TagKeys) =>
                iam.untagOpenIDConnectProvider({ ...provider, TagKeys }),
              tag: (tags) =>
                iam.tagOpenIDConnectProvider({
                  ...provider,
                  Tags: tagList(tags, "Key", "Value") ?? [],
                }),
            },
          );
        }
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: ({ Arn }) =>
      confirmDelete(
        iamClient().deleteOpenIDConnectProvider({
          OpenIDConnectProviderArn: Arn,
        }),
        "Check the provider in IAM, then try again.",
      ),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this IAMOpenIdConnectProvider would delete the provider, and nobody could assume a role through it. Declare another provider with a new ID, name it in the trust policies of the roles, and then remove this one."
        : undefined,
  });

export type IAMOpenIdConnectProviderInstance = InstanceType<
  typeof IAMOpenIdConnectProvider
>;

async function getProvider(
  OpenIDConnectProviderArn: string,
): Promise<GetOpenIDConnectProviderOutput> {
  try {
    return await iamClient().getOpenIDConnectProvider({
      OpenIDConnectProviderArn,
    });
  } catch (error) {
    throw readError("IAMOpenIdConnectProvider", error);
  }
}

/**
 * Returns `wanted` if `actual` has the same entries. The blueprint doesn't say
 * in which order IAM returns them.
 */
function inOrderOf(
  wanted: string[] | undefined,
  actual: string[] = [],
): string[] {
  const same =
    Array.isArray(wanted) &&
    new Set(wanted).size === new Set(actual).size &&
    wanted.every((entry) => actual.includes(entry));
  return same ? wanted : actual;
}
