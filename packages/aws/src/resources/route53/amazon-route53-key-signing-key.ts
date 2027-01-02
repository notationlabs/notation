// Checking level: untested
import { randomUUID } from "node:crypto";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetDNSSECOutput } from "@notation/blueprints-aws-route53";
import * as v from "valibot";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { amazonRoute53Client } from "./client";
import {
  changeIdOf,
  checkChange,
  codeOf,
  DS_RECORD,
  findDNSSEC,
  hostedZoneId,
  messageOf,
  readDNSSEC,
} from "./dnssec";

export type AmazonRoute53KeySigningKeyKey = {
  HostedZoneId: string;
  Name: string;
};

export type AmazonRoute53KeySigningKeyUpdateParams = {
  Status?: "ACTIVE" | "INACTIVE";
};

export type AmazonRoute53KeySigningKeySchema = {
  Key: AmazonRoute53KeySigningKeyKey;
  CreateParams: AmazonRoute53KeySigningKeyKey & {
    KmsArn: string;
  } & AmazonRoute53KeySigningKeyUpdateParams;
  UpdateParams: AmazonRoute53KeySigningKeyUpdateParams;
  ReadResult: {
    DSRecord?: string;
    DNSKEYRecord?: string;
    PublicKey?: string;
    KeyTag?: number;
    SigningAlgorithmType?: number;
    DigestAlgorithmType?: number;
    DigestValue?: string;
  };
};

const amazonRoute53KeySigningKey = resource<AmazonRoute53KeySigningKeySchema>({
  type: "aws/route53/AmazonRoute53KeySigningKey",
  provider: "@notation/aws/resources/route53",
  deletes: "the key that the DS record of the domain names",
  requireCreateResult: true,
  untested: true,
});

const fixed = (name: string) => () =>
  `Route 53 can't change ${name} of a key-signing key, and resolvers that trust the old key would refuse the answers of a new one. Set it back. To change the key, declare another one with its own ID and name, add its DS record at the parent, and remove the old key after that.`;

const text = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;
const number = { ...text, value: v.number() } as const;

const amazonRoute53KeySigningKeySchema =
  amazonRoute53KeySigningKey.defineSchema({
    HostedZoneId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: hostedZoneId,
      rejectReplace: fixed("HostedZoneId"),
    },
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[A-Za-z0-9_]{3,128}$/,
          "Expected 3 to 128 letters, digits and underscores",
        ),
      ),
      rejectReplace: fixed("Name"),
    },
    /**
     * The KMS key in `us-east-1` that signs, of the type `ECC_NIST_P256` for
     * `SIGN_VERIFY`.
     */
    KmsArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^arn:[^:]+:kms:us-east-1:\d{12}:key\/.+$/,
          "Expected the ARN of a KMS key in us-east-1",
        ),
      ),
      rejectReplace: fixed("KmsArn"),
    },
    /** Whether Route 53 signs with the key. */
    Status: {
      propertyType: "param",
      presence: "optional",
      default: "ACTIVE",
      value: v.picklist(["ACTIVE", "INACTIVE"]),
    },
    /** The DS record to add at the registrar or in the parent zone. */
    DSRecord: text,
    DNSKEYRecord: text,
    PublicKey: text,
    KeyTag: number,
    SigningAlgorithmType: number,
    DigestAlgorithmType: number,
    DigestValue: text,
  } as const);

/**
 * Untested. Replacement is disabled. A key that signs the DNSSEC keys of a
 * public hosted zone, backed by a KMS key. Create fails if the zone has a key
 * with the name. Unless the signing of the zone is off, deploy deletes the key
 * only after `Status` was `INACTIVE`.
 *
 * Follows the blueprint `aws/route53/key-signing-key` at version 1.0.1.
 */
export const AmazonRoute53KeySigningKey =
  amazonRoute53KeySigningKeySchema.defineOperations({
    create: async (params) => {
      const { HostedZoneId, Name } = params;
      const live = await findDNSSEC(HostedZoneId);
      if (live && findKey(live, Name)) {
        throw new Error(
          `Refusing to take over an existing ${nameOf(params)}. Choose another name. If a deploy that was interrupted made the key, and no DS record names it, you can also delete it in Route 53.`,
        );
      }
      const route53 = amazonRoute53Client();
      try {
        await route53.createKeySigningKey({
          CallerReference: randomUUID(),
          HostedZoneId,
          Name,
          KeyManagementServiceArn: params.KmsArn,
          Status: params.Status ?? "ACTIVE",
        });
      } catch (error) {
        const known = matchError(error, route53.createKeySigningKey);
        // The name was free, so another key has the same KMS key, someone else
        // made this one, or the SDK sent the request again after a lost answer.
        if (known?.kind === "already exists") {
          throw new ResourceCreationUnknownError(
            `${messageOf(error)} Look at the key-signing keys of the hosted zone ${HostedZoneId} in Route 53. Each needs its own KMS key.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // KmsArn is left out, because it can't change.
    read: async ({ HostedZoneId, Name }, context) => {
      const live = findKey(await readDNSSEC(HostedZoneId), Name);
      if (!live) {
        throw new ResourceNotFoundError(
          "AmazonRoute53KeySigningKey was not found",
        );
      }
      checkState(
        nameOf({ HostedZoneId, Name }),
        live.Status,
        { changing: ["DELETING"], failed: [] },
        context,
      );
      return {
        HostedZoneId,
        Name,
        // A key that needs attention has another status than config, so the
        // update reports it.
        Status: live.Status as AmazonRoute53KeySigningKeyUpdateParams["Status"],
        DSRecord: live.DSRecord,
        DNSKEYRecord: live.DNSKEYRecord,
        PublicKey: live.PublicKey,
        KeyTag: live.KeyTag,
        SigningAlgorithmType: live.SigningAlgorithmType,
        DigestAlgorithmType: live.DigestAlgorithmType,
        DigestValue: live.DigestValue,
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        if (!("Status" in patch)) return;
        const wanted = params.Status ?? "ACTIVE";
        const verb = wanted === "ACTIVE" ? "activate" : "deactivate";
        if (typeof context?.changeId === "string") {
          await checkChange(
            context.changeId,
            `${verb} ${nameOf(key)}`,
            context,
          );
        }
        const live = findKey(await readDNSSEC(key.HostedZoneId), key.Name);
        if (live?.Status === wanted) return;
        if (live && BROKEN.includes(live.Status ?? "")) {
          throw new Error(
            `Route 53 reports ${live.Status} for ${nameOf(key)}. ${live.StatusMessage ?? ""} Check that the KMS key is enabled and that its policy lets dnssec-route53.amazonaws.com use it. Then repair the key in Route 53 and deploy again.`,
          );
        }
        throw await setStatus(key, wanted, context);
      }),

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const dnssec = await findDNSSEC(key.HostedZoneId);
        const live = dnssec && findKey(dnssec, key.Name);
        if (!live) return;
        if (live.Status === "DELETING") {
          throw waiting(`Route 53 to delete ${nameOf(key)}`, context);
        }
        if (typeof context?.changeId === "string") {
          await checkChange(
            context.changeId,
            `deactivate ${nameOf(key)}`,
            context,
          );
        }
        // The DS record can also name a key that is broken.
        if (
          live.Status !== "INACTIVE" &&
          dnssec.Status?.ServeSignature !== "NOT_SIGNING"
        ) {
          throw new ResourceDeletionRefusedError(
            live.Status === "ACTIVE"
              ? `The hosted zone ${key.HostedZoneId} signs its answers with ${nameOf(key)}. ${DS_RECORD} Then set Status to INACTIVE, or turn off the signing of the zone, and deploy. After that, remove the key.`
              : `Route 53 reports ${live.Status} for ${nameOf(key)}, and the signing of the zone isn't off. ${DS_RECORD} Then turn off the signing of the zone and deploy, or repair the key in Route 53, set Status to INACTIVE and deploy. After that, remove the key.`,
          );
        }
        if (live.Status === "ACTIVE") {
          throw await setStatus(
            key,
            "INACTIVE",
            context,
            ResourceDeletionRefusedError,
          );
        }
        const route53 = amazonRoute53Client();
        try {
          await route53.deleteKeySigningKey(key);
        } catch (error) {
          const known = matchError(error, route53.deleteKeySigningKey);
          if (known?.kind === "not found") return;
          if (known?.kind === "refused") {
            throw new ResourceDeletionRefusedError(
              `Route 53 refused to delete ${nameOf(key)}: ${messageOf(error)}`,
              { cause: error },
            );
          }
          throw mapToStandardError(error, { known });
        }
      }),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this key-signing key would make the domain unreachable for resolvers that trust its DS record."
        : undefined,
  });

export type AmazonRoute53KeySigningKeyInstance = InstanceType<
  typeof AmazonRoute53KeySigningKey
>;

const BROKEN = ["ACTION_NEEDED", "INTERNAL_FAILURE"];

const nameOf = (key: AmazonRoute53KeySigningKeyKey) =>
  `the key-signing key ${key.Name} of the hosted zone ${key.HostedZoneId}`;

const findKey = ({ KeySigningKeys }: GetDNSSECOutput, name: string) =>
  KeySigningKeys?.find((entry) => entry.Name === name);

/** Changes the status, and returns the error that makes deploy wait for it. */
async function setStatus(
  { HostedZoneId, Name }: AmazonRoute53KeySigningKeyKey,
  wanted: "ACTIVE" | "INACTIVE",
  context: Parameters<typeof waiting>[1],
  /** The class of the error when Route 53 refuses the change. */
  Refused: new (message: string, options: ErrorOptions) => Error = Error,
) {
  const route53 = amazonRoute53Client();
  const name = nameOf({ HostedZoneId, Name });
  const active = wanted === "ACTIVE";
  try {
    const output = active
      ? await route53.activateKeySigningKey({ HostedZoneId, Name })
      : await route53.deactivateKeySigningKey({ HostedZoneId, Name });
    return waiting(
      `Route 53 to ${active ? "activate" : "deactivate"} ${name}`,
      context,
      { changeId: changeIdOf(output) },
    );
  } catch (error) {
    const code = codeOf(error);
    if (code === "KeySigningKeyInParentDSRecord") {
      throw new Refused(
        `Route 53 can't deactivate ${name}, because the parent zone trusts it. ${DS_RECORD}`,
        { cause: error },
      );
    }
    if (code === "KeySigningKeyInUse") {
      throw new Refused(
        `Route 53 can't deactivate ${name}, because it is the only active key of a zone that is signing. Activate another key first, or turn off the signing.`,
        { cause: error },
      );
    }
    throw mapToStandardError(error);
  }
}
