// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { emrClient } from "./client";
import { emrName, findInPages, messageOf } from "./shared";

const text = v.pipe(v.string(), v.minLength(1));
const hours = v.pipe(v.number(), v.integer(), v.minValue(1));

/**
 * The members that the management guide of EMR documents. None of them is a
 * secret. Others are refused, because they would go into the state as text.
 */
const document = v.strictObject({
  EncryptionConfiguration: v.optional(
    v.strictObject({
      EnableInTransitEncryption: v.boolean(),
      EnableAtRestEncryption: v.boolean(),
      InTransitEncryptionConfiguration: v.optional(
        v.strictObject({
          TLSCertificateConfiguration: v.strictObject({
            CertificateProviderType: v.picklist(["EMR", "PEM", "Custom"]),
            S3Object: v.optional(text),
            CertificateProviderClass: v.optional(text),
            AwsKmsKey: v.optional(text),
            SecretTags: v.optional(
              v.array(v.strictObject({ Key: text, Value: v.string() })),
            ),
            ValidityInDays: v.optional(
              v.pipe(v.number(), v.integer(), v.minValue(1)),
            ),
            WildcardDnsSuffix: v.optional(text),
          }),
        }),
      ),
      AtRestEncryptionConfiguration: v.optional(
        v.strictObject({
          S3EncryptionConfiguration: v.optional(
            v.strictObject({
              EncryptionMode: text,
              AwsKmsKey: v.optional(text),
              S3Object: v.optional(text),
              EncryptionKeyProviderClass: v.optional(text),
              Overrides: v.optional(
                v.array(
                  v.strictObject({
                    BucketName: text,
                    EncryptionMode: text,
                    AwsKmsKey: v.optional(text),
                  }),
                ),
              ),
            }),
          ),
          LocalDiskEncryptionConfiguration: v.optional(
            v.strictObject({
              EncryptionKeyProviderType: v.picklist(["AwsKms", "Custom"]),
              EnableEbsEncryption: v.optional(v.boolean()),
              AwsKmsKey: v.optional(text),
              S3Object: v.optional(text),
              EncryptionKeyProviderClass: v.optional(text),
            }),
          ),
        }),
      ),
      EMRWALEncryptionConfiguration: v.optional(
        v.strictObject({ AwsKmsKey: v.optional(text) }),
      ),
    }),
  ),
  AuthenticationConfiguration: v.optional(
    v.strictObject({
      KerberosConfiguration: v.strictObject({
        Provider: v.picklist(["ClusterDedicatedKdc", "ExternalKdc"]),
        ClusterDedicatedKdcConfiguration: v.optional(
          v.strictObject({
            TicketLifetimeInHours: v.optional(hours),
            CrossRealmTrustConfiguration: v.optional(
              v.strictObject({
                Realm: text,
                Domain: text,
                AdminServer: text,
                KdcServer: text,
              }),
            ),
          }),
        ),
        ExternalKdcConfiguration: v.optional(
          v.strictObject({
            TicketLifetimeInHours: v.optional(hours),
            KdcServerType: v.literal("Single"),
            AdminServer: text,
            KdcServer: text,
            AdIntegrationConfiguration: v.optional(
              v.strictObject({ AdRealm: text, AdDomain: text, AdServer: text }),
            ),
          }),
        ),
      }),
    }),
  ),
  AuthorizationConfiguration: v.optional(
    v.strictObject({
      EmrFsConfiguration: v.strictObject({
        RoleMappings: v.pipe(
          v.array(
            v.strictObject({
              Role: text,
              IdentifierType: v.picklist(["User", "Group", "Prefix"]),
              Identifiers: v.pipe(v.array(text), v.minLength(1)),
            }),
          ),
          v.minLength(1),
        ),
      }),
    }),
  ),
  InstanceMetadataServiceConfiguration: v.optional(
    v.strictObject({
      MinimumInstanceMetadataServiceVersion: v.picklist([1, 2]),
      HttpPutResponseHopLimit: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(64),
      ),
    }),
  ),
});

export type EMRSecurityConfigurationDocument = v.InferOutput<typeof document>;

export type EMRSecurityConfigurationSchema = {
  Key: { Name: string };
  CreateParams: {
    Name: string;
    SecurityConfiguration: EMRSecurityConfigurationDocument;
  };
  UpdateParams: {};
  ReadResult: {};
};

const emrSecurityConfiguration = resource<EMRSecurityConfigurationSchema>({
  type: "aws/emr/EMRSecurityConfiguration",
  provider: "@notation/aws/resources/emr",
  deletes: false,
  untested: true,
  requireCreateResult: true,
});

/**
 * Untested. Replacement is disabled. Encryption, Kerberos, roles for S3 and
 * instance metadata settings that EMR clusters use when they start. EMR can't
 * change one. Create fails when one has the name, and deploy doesn't take it
 * over.
 *
 * Follows the blueprint `aws/emr/security-configuration` at version 1.0.0.
 */
export const EMRSecurityConfiguration = emrSecurityConfiguration
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: emrName(10_280),
    },
    /** Deploy sends it as JSON. It can't detect a change that isn't in code. */
    SecurityConfiguration: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: document,
    },
  } as const)
  .defineOperations({
    create: async ({ Name, SecurityConfiguration }) => {
      if (await exists(Name)) {
        throw new Error(
          `Refusing to take over an existing EMR security configuration named ${Name}. Choose another name, or delete it if it is yours and no cluster needs it.`,
        );
      }
      const emr = emrClient();
      try {
        await emr.createSecurityConfiguration({
          Name,
          SecurityConfiguration: JSON.stringify(SecurityConfiguration),
        });
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, emr.createSecurityConfiguration),
        });
      }
    },

    read: async ({ Name }) => {
      if (!(await exists(Name))) {
        throw new ResourceNotFoundError(
          "EMRSecurityConfiguration was not found",
        );
      }
      return { Name };
    },

    delete: async ({ Name }) => {
      if (!(await exists(Name))) return;
      const emr = emrClient();
      try {
        await emr.deleteSecurityConfiguration({ Name });
      } catch (error) {
        const known = matchError(error, emr.deleteSecurityConfiguration);
        if (known?.code === "InvalidRequestException") {
          if (!(await exists(Name))) return;
          throw new ResourceDeletionRefusedError(
            `EMR refused to delete the security configuration ${Name}: ${messageOf(error)}`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },
  });

export type EMRSecurityConfigurationInstance = InstanceType<
  typeof EMRSecurityConfiguration
>;

/**
 * Looks for the name in the list, because EMR has no error for a missing
 * configuration. It answers as it does for any wrong input.
 */
async function exists(Name: string): Promise<boolean> {
  const emr = emrClient();
  try {
    const found = await findInPages(
      async (Marker) => {
        const output = await emr.listSecurityConfigurations({ Marker });
        return {
          entries: output.SecurityConfigurations,
          Marker: output.Marker,
        };
      },
      (entry) => entry.Name === Name,
    );
    return found !== undefined;
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, emr.listSecurityConfigurations),
    });
  }
}
