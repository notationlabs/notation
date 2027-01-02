// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  CreateGrantInput,
  ListGrantsInput,
  ListGrantsOutput,
} from "@notation/blueprints-aws-kms";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { isSet } from "src/resources/utils/is-set";
import { optionalPackage } from "src/resources/utils/optional-package";
import { kmsClient } from "./client";
import { KMSKey } from "./kms-key";

const values = (
  await optionalPackage(
    "kms",
    () => import("@notation/blueprints-aws-kms/grant"),
  )
).values;

const principal = v.pipe(
  v.string(),
  v.regex(/^[\w+=,.@:/-]{1,256}$/, "Expected the ARN of a principal"),
);
const servicePrincipal = v.pipe(
  v.string(),
  v.maxLength(128),
  v.regex(
    /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+){2,}$/,
    "Expected a service principal such as dynamodb.amazonaws.com",
  ),
);
const encryptionContext = v.pipe(
  v.record(v.string(), v.pipe(v.string(), v.maxLength(384))),
  v.maxEntries(8, "Expected at most 8 pairs"),
);
const constraints = v.strictObject({
  /** Pairs that the encryption context of a request must include. */
  EncryptionContextSubset: v.optional(encryptionContext),
  /** The whole encryption context that a request must have. */
  EncryptionContextEquals: v.optional(encryptionContext),
  /** The resource on behalf of which a service makes the request. */
  SourceArn: v.optional(
    v.pipe(
      v.string(),
      v.maxLength(512),
      v.regex(
        /^arn:aws[a-z0-9-]*:[a-z0-9-]+:[a-z0-9-]*:[0-9]{12}:.+$/,
        "Expected the ARN of a resource",
      ),
    ),
  ),
});

export type KMSGrantKey = { KeyId: string; GrantId: string };

export type KMSGrantCreateParams = {
  KeyId: string;
  Name: string;
  Operations: (typeof values)["Operations"][number][];
  GranteePrincipal?: string;
  GranteeServicePrincipal?: string;
  RetiringPrincipal?: string;
  RetiringServicePrincipal?: string;
  Constraints?: v.InferOutput<typeof constraints>;
};

export type KMSGrantSchema = {
  Key: KMSGrantKey;
  CreateParams: KMSGrantCreateParams;
  UpdateParams: undefined;
  ReadResult: {};
};

const kmsGrant = resource<KMSGrantSchema>({
  type: "aws/kms/KMSGrant",
  provider: "@notation/aws/resources/kms",
  deletes: false,
  untested: true,
  // The blueprint says that a new grant can take up to 5 minutes to spread.
  readLagsCreate: true,
  // The grant belongs to the key, and is lost with it.
  blocksDeleteOf: [KMSKey.type],
});

const kmsGrantSchema = kmsGrant.defineSchema({
  /** The ID or ARN of the key. A key in another account needs the ARN. */
  KeyId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(arn:[^:]+:kms:[^:]+:\d{12}:key\/)?[a-zA-Z0-9-]+$/,
        "Expected the ID or ARN of a KMS key, and not an alias",
      ),
    ),
  },
  GrantId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * Required, because AWS KMS makes another grant each time it gets a request
   * without a name. Deploy refuses a name that a grant of the key has.
   */
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9:/_-]{1,256}$/,
        "Expected 1 to 256 letters, digits and : / _ -",
      ),
    ),
  },
  /** What the grant allows. The key must support each operation. */
  Operations: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.array(v.picklist(values.Operations)), v.minLength(1)),
  },
  /** The ARN of who gets the access. */
  GranteePrincipal: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: principal,
  },
  /**
   * The AWS service that gets the access, in place of `GranteePrincipal`. It
   * needs `SourceArn` in `Constraints`, and who can retire the grant.
   */
  GranteeServicePrincipal: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: servicePrincipal,
  },
  /** The ARN of who can retire the grant. */
  RetiringPrincipal: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: principal,
  },
  /** The AWS service that can retire the grant. */
  RetiringServicePrincipal: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: servicePrincipal,
  },
  Constraints: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: constraints,
  },
} as const);

/**
 * Untested. Replacement is disabled. A grant that lets a principal use a KMS
 * key. AWS KMS can't change a grant. Create fails when the key has a grant with
 * the name, and deploy doesn't take it over. The grant token isn't kept,
 * because it is a secret.
 *
 * Follows the blueprint `aws/kms/grant` at version 1.0.0.
 */
export const KMSGrant = kmsGrantSchema.defineOperations({
  // With a name, a request that the SDK repeats returns the same grant. It
  // would also return the same grant of someone else, so look for that first.
  create: async (params) => {
    const existing = await findGrant(
      { KeyId: params.KeyId },
      "Name",
      params.Name,
    );
    if (existing) {
      throw new Error(
        `The KMS key ${params.KeyId} already has a grant named ${params.Name}, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the grant ${existing.GrantId}. Revoke it and deploy again only if it is yours and nothing uses it. Otherwise choose another name.`,
      );
    }
    const kms = kmsClient();
    try {
      const { GrantId } = await kms.createGrant({
        KeyId: params.KeyId,
        Name: params.Name,
        Operations: params.Operations,
        GranteePrincipal: params.GranteePrincipal,
        GranteeServicePrincipal: params.GranteeServicePrincipal,
        RetiringPrincipal: params.RetiringPrincipal,
        RetiringServicePrincipal: params.RetiringServicePrincipal,
        Constraints: params.Constraints,
      } as CreateGrantInput);
      if (!GrantId) {
        throw new Error(
          `AWS KMS returned no ID for the grant ${params.Name}. Check the grants of the key before you deploy again.`,
        );
      }
      return { GrantId };
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  // Nothing but the key is read, because AWS KMS can't change a grant.
  read: async ({ KeyId, GrantId }) => {
    const live = await findGrant({ KeyId, GrantId }, "GrantId", GrantId);
    if (!live) throw new ResourceNotFoundError("KMSGrant was not found");
    return { KeyId, GrantId };
  },

  delete: async ({ KeyId, GrantId }) => {
    try {
      await kmsClient().revokeGrant({ KeyId, GrantId });
    } catch (error) {
      if (isNotFound(error)) return;
      throw mapToStandardError(error);
    }
  },

  deriveParams: ({ config }) => {
    if (
      isSet(config, "GranteePrincipal") ===
      isSet(config, "GranteeServicePrincipal")
    ) {
      throw new Error(
        "A KMSGrant needs either GranteePrincipal or GranteeServicePrincipal.",
      );
    }
    return {};
  },
});

export type KMSGrantInstance = InstanceType<typeof KMSGrant>;

type LiveGrant = ListGrantsOutput["Grants"][number];

// The blueprint records the status 404, but AWS KMS can answer with 400, and
// the client then doesn't recognise the error.
const isNotFound = (error: unknown) =>
  errorMetadata(error)?.code === "NotFoundException" ||
  matchError(error)?.kind === "not found";

/** Returns undefined if the key doesn't exist, or has no such grant. */
async function findGrant(
  filter: Pick<ListGrantsInput, "KeyId" | "GrantId">,
  by: "Name" | "GrantId",
  value: string,
): Promise<LiveGrant | undefined> {
  const kms = kmsClient();
  try {
    return await findEntry(
      async (Marker) => {
        const page = await kms.listGrants({
          ...filter,
          Limit: 100,
          Marker,
        });
        return {
          entries: page.Grants?.filter((grant) => grant[by] === value),
          next: page.Truncated ? page.NextMarker : undefined,
          more: page.Truncated,
        };
      },
      (grant) => [grant[by]],
      [value],
    );
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw mapToStandardError(error);
  }
}
