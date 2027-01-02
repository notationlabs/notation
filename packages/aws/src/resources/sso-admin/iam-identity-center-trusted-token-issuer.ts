// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
} from "@notation/resource";
import { findEntry } from "src/resources/utils/find-entry";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { iamIdentityCenterClient } from "./client";
import { change, create, instanceArnValue, read, remove } from "./shared";

const NAME = "IAMIdentityCenterTrustedTokenIssuer";

export type IAMIdentityCenterTrustedTokenIssuerKey = {
  TrustedTokenIssuerArn: string;
};

type Configuration = {
  OidcJwtConfiguration: {
    IssuerUrl: string;
    ClaimAttributePath: string;
    IdentityStoreAttributePath: string;
    JwksRetrievalOption: "OPEN_ID_DISCOVERY";
  };
};

export type IAMIdentityCenterTrustedTokenIssuerUpdateParams = {
  Name: string;
  TrustedTokenIssuerConfiguration: Configuration;
  Tags?: Tags;
};

export type IAMIdentityCenterTrustedTokenIssuerCreateParams =
  IAMIdentityCenterTrustedTokenIssuerUpdateParams & { InstanceArn: string };

export type IAMIdentityCenterTrustedTokenIssuerSchema = {
  Key: IAMIdentityCenterTrustedTokenIssuerKey;
  CreateParams: IAMIdentityCenterTrustedTokenIssuerCreateParams;
  UpdateParams: IAMIdentityCenterTrustedTokenIssuerUpdateParams;
  ReadResult: {};
};

const iamIdentityCenterTrustedTokenIssuer =
  resource<IAMIdentityCenterTrustedTokenIssuerSchema>({
    type: "aws/sso-admin/IAMIdentityCenterTrustedTokenIssuer",
    provider: "@notation/aws/resources/sso-admin",
    deletes: "access to the applications that use it",
    untested: true,
    // The blueprint doesn't say how soon a read finds a new issuer.
    readLagsCreate: true,
  });

const path = (pattern: RegExp) =>
  v.pipe(
    v.string(),
    v.maxLength(255),
    v.regex(pattern, "Expected the path of an attribute, such as emails.value"),
  );

const iamIdentityCenterTrustedTokenIssuerSchema =
  iamIdentityCenterTrustedTokenIssuer.defineSchema({
    TrustedTokenIssuerArn: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    InstanceArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: instanceArnValue,
    },
    Name: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.regex(
          /^[\w+=,.@-]{1,255}$/,
          "Expected 1 to 255 letters, digits and _ + = , . @ -",
        ),
      ),
    },
    /** How IAM Identity Center checks a token and finds its user. */
    TrustedTokenIssuerConfiguration: {
      propertyType: "param",
      presence: "required",
      value: v.strictObject({
        OidcJwtConfiguration: v.strictObject({
          /** The issuer in the tokens. It can't change. */
          IssuerUrl: v.pipe(
            v.string(),
            v.maxLength(512),
            v.regex(
              /^https?:\/\/[-a-zA-Z0-9+&@/%=~_|!:,.;]*[-a-zA-Z0-9+&@/%=~_|]$/,
              "Expected the URL of the issuer",
            ),
            v.check(
              (url) => !url.endsWith("/.well-known/openid-configuration"),
              "Expected the URL without /.well-known/openid-configuration",
            ),
          ),
          /** The attribute in the token that names the user. */
          ClaimAttributePath: path(/^\p{L}+(?:(\.|_)\p{L}+){0,2}$/u),
          /** The attribute in the identity store that it must equal. */
          IdentityStoreAttributePath: path(/^\p{L}+(?:\.\p{L}+){0,2}$/u),
          JwksRetrievalOption: v.literal("OPEN_ID_DISCOVERY"),
        }),
      }),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: v.record(v.string(), v.string()),
    },
  } as const);

/**
 * Untested. Replacement is disabled. An outside identity provider whose tokens
 * IAM Identity Center accepts for its users. Create fails if the instance has an
 * issuer with the name.
 *
 * Follows the blueprint `aws/sso-admin/trusted-token-issuer` at version 1.0.0.
 */
export const IAMIdentityCenterTrustedTokenIssuer =
  iamIdentityCenterTrustedTokenIssuerSchema.defineOperations({
    create: async (params) => {
      const { InstanceArn, Name } = params;
      // AWS has a new ARN for each create. So the name tells whether an earlier
      // deploy made the issuer and stopped before it recorded it.
      const existing = await findByName(InstanceArn, Name);
      if (existing) {
        throw new Error(
          `IAM Identity Center already has the trusted token issuer ${existing.TrustedTokenIssuerArn} with the name ${Name}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. Delete the issuer and deploy again only if no application uses it.`,
        );
      }
      const { TrustedTokenIssuerArn } = await create(() =>
        iamIdentityCenterClient().createTrustedTokenIssuer({
          InstanceArn,
          Name,
          TrustedTokenIssuerType: "OIDC_JWT",
          TrustedTokenIssuerConfiguration:
            params.TrustedTokenIssuerConfiguration,
          Tags: tagList(params.Tags, "Key", "Value"),
        }),
      );
      if (!TrustedTokenIssuerArn) {
        throw new ResourceCreationUnknownError(
          "AWS returned no ARN for the trusted token issuer. Check the instance before you deploy again.",
        );
      }
      return { TrustedTokenIssuerArn };
    },

    // The instance is left out, because the issuer can't move.
    read: async ({ TrustedTokenIssuerArn }, _context, params) => {
      const live = await read(NAME, () =>
        iamIdentityCenterClient().describeTrustedTokenIssuer({
          TrustedTokenIssuerArn,
        }),
      );
      const oidc = live.TrustedTokenIssuerConfiguration?.OidcJwtConfiguration;
      const sent = params?.TrustedTokenIssuerConfiguration.OidcJwtConfiguration;
      return {
        TrustedTokenIssuerArn,
        Name: live.Name,
        TrustedTokenIssuerConfiguration: {
          OidcJwtConfiguration: {
            // No call changes the URL of an issuer. A live one that differs is
            // another form of it, which an update can't change.
            IssuerUrl: sent?.IssuerUrl ?? oidc?.IssuerUrl,
            ClaimAttributePath: oidc?.ClaimAttributePath,
            IdentityStoreAttributePath: oidc?.IdentityStoreAttributePath,
            JwksRetrievalOption: oidc?.JwksRetrievalOption,
          } as Configuration["OidcJwtConfiguration"],
        },
        Tags: await readTags(TrustedTokenIssuerArn),
      };
    },

    update: async ({ TrustedTokenIssuerArn }, patch, params) => {
      if ("Name" in patch || "TrustedTokenIssuerConfiguration" in patch) {
        const { IssuerUrl: _fixed, ...OidcJwtConfiguration } =
          params.TrustedTokenIssuerConfiguration.OidcJwtConfiguration;
        await change(() =>
          iamIdentityCenterClient().updateTrustedTokenIssuer({
            TrustedTokenIssuerArn,
            Name: params.Name,
            TrustedTokenIssuerConfiguration: { OidcJwtConfiguration },
          }),
        );
      }
      if ("Tags" in patch) {
        await setTags(TrustedTokenIssuerArn, params.Tags ?? {});
      }
    },

    delete: async ({ TrustedTokenIssuerArn }) => {
      await remove(
        () =>
          iamIdentityCenterClient().deleteTrustedTokenIssuer({
            TrustedTokenIssuerArn,
          }),
        "The issuer still exists.",
      );
    },

    rejectChange: (previous, desired) => {
      const before = urlOf(previous.TrustedTokenIssuerConfiguration);
      const after = urlOf(desired?.TrustedTokenIssuerConfiguration);
      return typeof before === "string" &&
        typeof after === "string" &&
        before !== after
        ? "AWS can't change the IssuerUrl of a trusted token issuer. Declare another issuer with its own ID and name, move your applications to it, and then remove this one."
        : undefined;
    },
  });

export type IAMIdentityCenterTrustedTokenIssuerInstance = InstanceType<
  typeof IAMIdentityCenterTrustedTokenIssuer
>;

/** Returns undefined for a URL that deploy doesn't know yet. */
function urlOf(configuration: Configuration | undefined): string | undefined {
  if (!configuration || isUnknownAfterApply(configuration)) return undefined;
  const { OidcJwtConfiguration: oidc } = configuration;
  return isUnknownAfterApply(oidc) ? undefined : oidc.IssuerUrl;
}

const findByName = (InstanceArn: string, name: string) =>
  change(() =>
    findEntry(
      async (NextToken) => {
        const page = await iamIdentityCenterClient().listTrustedTokenIssuers({
          InstanceArn,
          NextToken,
        });
        return { entries: page.TrustedTokenIssuers, next: page.NextToken };
      },
      ({ Name }) => [Name],
      [name],
    ),
  );

// A read makes this after it has found the issuer. So an error that says that
// the issuer is missing must not make deploy create it again.
const readTags = (ResourceArn: string): Promise<Tags> =>
  change(() =>
    allTags(async (NextToken) => {
      const output = await iamIdentityCenterClient().listTagsForResource({
        ResourceArn,
        NextToken,
      });
      return {
        tags: tagsOfList(output.Tags, "Key", "Value"),
        next: output.NextToken,
      };
    }),
  );

async function setTags(ResourceArn: string, wanted: Tags): Promise<void> {
  const client = iamIdentityCenterClient();
  const current = await readTags(ResourceArn);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => client.untagResource({ ResourceArn, TagKeys }),
      tag: (tags) =>
        client.tagResource({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
