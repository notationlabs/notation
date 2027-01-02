// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetSAMLProviderOutput } from "@notation/blueprints-aws-iam";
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

export type IAMSamlProviderKey = { Arn: string };

export type IAMSamlProviderUpdateParams = {
  SAMLMetadataDocument: string;
  Tags?: Tags;
};

export type IAMSamlProviderSchema = {
  Key: IAMSamlProviderKey;
  CreateParams: IAMSamlProviderUpdateParams & { Name: string };
  UpdateParams: IAMSamlProviderUpdateParams;
  ReadResult: { ValidUntil?: Date };
};

const iamSamlProvider = resource<IAMSamlProviderSchema>({
  type: "aws/iam/IAMSamlProvider",
  provider: "@notation/aws/resources",
  deletes: false,
  readLagsCreate: true,
});

const iamSamlProviderSchema = iamSamlProvider.defineSchema({
  Arn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(/^[\w.-]{1,128}$/, "Expected 1 to 128 letters, digits and _ . -"),
    ),
  },
  /** The XML metadata that the identity provider generates. */
  SAMLMetadataDocument: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1_000), v.maxLength(10_000_000)),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  /** When the metadata expires. */
  ValidUntil: {
    propertyType: "computed",
    presence: "optional",
    value: v.date(),
  },
} as const);

/**
 * A SAML 2.0 provider whose users can assume IAM roles. Create fails when a
 * provider has the name, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/iam/saml-provider` at version 1.0.0.
 */
export const IAMSamlProvider = iamSamlProviderSchema.defineOperations({
  create: async (params) => {
    try {
      const output = await iamClient().createSAMLProvider({
        Name: params.Name,
        SAMLMetadataDocument: params.SAMLMetadataDocument,
        Tags: tagList(params.Tags, "Key", "Value"),
      });
      return { Arn: output.SAMLProviderArn };
    } catch (error) {
      throw createError(error);
    }
  },

  // The name is left out, because it can't change.
  read: async ({ Arn }) => {
    const provider = await getProvider(Arn);
    return {
      Arn,
      SAMLMetadataDocument: provider.SAMLMetadataDocument,
      Tags: tagsOfList(provider.Tags, "Key", "Value"),
      ValidUntil: provider.ValidUntil,
    };
  },

  update: async ({ Arn }, patch, params) => {
    const iam = iamClient();
    const current = await getProvider(Arn);
    try {
      if ("SAMLMetadataDocument" in patch) {
        await iam.updateSAMLProvider({
          SAMLProviderArn: Arn,
          SAMLMetadataDocument: params.SAMLMetadataDocument,
          // Deploy doesn't manage the mode. The blueprint doesn't say that IAM
          // keeps it when the request leaves it out.
          AssertionEncryptionMode: current.AssertionEncryptionMode,
        });
      }
      if ("Tags" in patch) {
        await replaceTags(
          tagsOfList(current.Tags, "Key", "Value"),
          params.Tags ?? {},
          {
            untag: (TagKeys) =>
              iam.untagSAMLProvider({ SAMLProviderArn: Arn, TagKeys }),
            tag: (tags) =>
              iam.tagSAMLProvider({
                SAMLProviderArn: Arn,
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
      iamClient().deleteSAMLProvider({ SAMLProviderArn: Arn }),
      "Check the provider in IAM, then try again.",
    ),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this IAMSamlProvider would delete the provider, and nobody could assume a role through it. Declare another provider with a new ID, name it in the trust policies of the roles, and then remove this one."
      : undefined,
});

export type IAMSamlProviderInstance = InstanceType<typeof IAMSamlProvider>;

async function getProvider(
  SAMLProviderArn: string,
): Promise<GetSAMLProviderOutput> {
  try {
    return await iamClient().getSAMLProvider({ SAMLProviderArn });
  } catch (error) {
    throw readError("IAMSamlProvider", error);
  }
}
