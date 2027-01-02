// Checking level: standard
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeCertificateOutput } from "@notation/blueprints-aws-acm";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { awsCertificateManagerClient } from "./client";

const values = (
  await optionalPackage(
    "acm",
    () => import("@notation/blueprints-aws-acm/certificate"),
  )
).values;

/** The algorithms of a request. The others only describe imported ones. */
const keyAlgorithms = ["RSA_2048", "EC_prime256v1", "EC_secp384r1"] as const;

// Lowercase only, because ACM doesn't document how it returns other names.
const domainName = v.pipe(
  v.string(),
  v.maxLength(253),
  v.regex(
    /^(\*\.)?((?!-)[a-z0-9-]{0,62}[a-z0-9]\.)+(?!-)[a-z0-9-]{1,62}[a-z0-9]$/,
    "Expected a domain name in lowercase, such as www.example.com or *.example.com",
  ),
);

const validationOptions = v.array(
  v.strictObject({
    DomainName: v.string(),
    /** The DNS record that proves that you control the domain. */
    ResourceRecord: v.strictObject({
      Name: v.string(),
      Type: v.picklist(values["DomainValidationOptions[].ResourceRecord.Type"]),
      Value: v.string(),
    }),
  }),
);

export type ACMCertificateKey = { CertificateArn: string };

export type ACMCertificateUpdateParams = { Tags?: Tags };

export type ACMCertificateCreateParams = {
  DomainName: string;
  SubjectAlternativeNames?: string[];
  KeyAlgorithm?: (typeof keyAlgorithms)[number];
  CertificateAuthorityArn?: string;
  Options?: { Export: (typeof values)["Options.Export"][number] };
} & ACMCertificateUpdateParams;

export type ACMCertificateSchema = {
  Key: ACMCertificateKey;
  CreateParams: ACMCertificateCreateParams;
  UpdateParams: ACMCertificateUpdateParams;
  ReadResult: {
    DomainValidationOptions: v.InferOutput<typeof validationOptions>;
    Status?: (typeof values)["Status"][number];
  };
};

const acmCertificate = resource<ACMCertificateSchema>({
  type: "aws/acm/ACMCertificate",
  provider: "@notation/aws/resources/acm",
  deletes: "certificate and its private key",
  // Each request makes a certificate with its own ARN, so both can exist.
  replaceCreatesFirst: true,
  readLagsCreate: true,
});

const acmCertificateSchema = acmCertificate.defineSchema({
  CertificateArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The main name, of up to 64 characters. `*.` covers one level of names. */
  DomainName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      domainName,
      v.maxLength(64, "Expected a main name of at most 64 characters"),
    ),
  },
  /** Other names that the certificate covers. */
  SubjectAlternativeNames: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.array(domainName), v.minLength(1), v.maxLength(100)),
  },
  KeyAlgorithm: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(keyAlgorithms),
    default: "RSA_2048",
  },
  /** The private CA that issues the certificate. Without it, Amazon does. */
  CertificateAuthorityArn: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^arn:[^:]+:acm-pca:[^:]+:\d{12}:certificate-authority\/.+$/,
        "Expected the ARN of a private certificate authority",
      ),
    ),
  },
  /** Whether you can export the certificate with its private key. */
  Options: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.strictObject({ Export: v.picklist(values["Options.Export"]) }),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  /**
   * The DNS records that prove that you control the names, by domain name.
   * Empty for a certificate of a private CA.
   */
  DomainValidationOptions: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: validationOptions,
  },
  /** The status when deploy last read the certificate. */
  Status: {
    propertyType: "computed",
    presence: "optional",
    value: v.picklist(values.Status),
  },
} as const);

/**
 * A TLS certificate that ACM requests, issues and renews. Create always
 * requests another certificate, and doesn't wait until ACM issues it. Delete
 * fails while an AWS service uses the certificate.
 *
 * Follows the blueprint `aws/acm/certificate` at version 1.1.1.
 */
export const ACMCertificate = acmCertificateSchema.defineOperations({
  create: async (params) => {
    const acm = awsCertificateManagerClient();
    try {
      const { CertificateArn } = await acm.requestCertificate({
        DomainName: params.DomainName,
        SubjectAlternativeNames: params.SubjectAlternativeNames,
        KeyAlgorithm: params.KeyAlgorithm,
        ...(params.CertificateAuthorityArn
          ? { CertificateAuthorityArn: params.CertificateAuthorityArn }
          : { ValidationMethod: "DNS" }),
        Options: params.Options,
        Tags: tagList(params.Tags, "Key", "Value"),
        // The SDK sends the request again when an answer is lost. With the
        // same token, ACM returns the same certificate.
        IdempotencyToken: randomUUID().replaceAll("-", ""),
      });
      if (!CertificateArn) {
        throw new ResourceCreationUnknownError(
          "Create did not return CertificateArn. Check ACM before retrying.",
        );
      }
      return { CertificateArn };
    } catch (error) {
      if (ResourceCreationUnknownError.is(error)) throw error;
      throw mapToStandardCreateError(error, {
        known: matchError(error, acm.requestCertificate),
      });
    }
  },

  // The params that can't change are left out, because a difference in the form
  // that ACM returns them in would replace the certificate.
  read: async ({ CertificateArn }, context) => {
    const certificate = await describe(CertificateArn);
    return {
      CertificateArn,
      Tags: await readTags(CertificateArn),
      DomainValidationOptions: validationRecords(certificate, context),
      Status: certificate.Status,
    };
  },

  update: async ({ CertificateArn }, patch, params) => {
    if (!("Tags" in patch)) return;
    const acm = awsCertificateManagerClient();
    const current = await readTags(CertificateArn);
    try {
      await replaceTags(current, params.Tags ?? {}, {
        // Without a value, ACM removes the tag whatever its value is.
        untag: (keys) =>
          acm.removeTagsFromCertificate({
            CertificateArn,
            Tags: keys.map((Key) => ({ Key })),
          }),
        tag: (tags) =>
          acm.addTagsToCertificate({
            CertificateArn,
            Tags: tagList(tags, "Key", "Value") ?? [],
          }),
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async ({ CertificateArn }, _state, context) =>
    keepContext(context, async () => {
      const acm = awsCertificateManagerClient();
      try {
        await acm.deleteCertificate({ CertificateArn });
      } catch (error) {
        const known = matchError(error, acm.deleteCertificate);
        if (known?.kind === "not found") return;
        if (known?.code !== "ResourceInUseException") {
          throw mapToStandardError(error, { known });
        }
        // The same destroy can have deleted the user of the certificate a
        // moment ago, so wait for about a minute before giving up.
        const inUse = typeof context?.inUse === "number" ? context.inUse : 0;
        if (inUse < 5) {
          throw waiting("other resources to release the certificate", context, {
            inUse: inUse + 1,
          });
        }
        throw new ResourceDeletionRefusedError(
          `The certificate ${CertificateArn} is still in use. Move the resources that InUseBy lists in ACM to another certificate, or delete them, then try again.`,
          { cause: error },
        );
      }
    }),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "ACM can't change the names, the key algorithm, the CA or the export option of a certificate, and replacing it would delete the certificate that your services use. Declare a second certificate with another ID. When ACM has issued it, move your services to it, then remove this one."
      : undefined,
});

export type ACMCertificateInstance = InstanceType<typeof ACMCertificate>;

type Certificate = NonNullable<DescribeCertificateOutput["Certificate"]>;

async function describe(CertificateArn: string): Promise<Certificate> {
  const acm = awsCertificateManagerClient();
  try {
    const { Certificate } = await acm.describeCertificate({ CertificateArn });
    if (!Certificate) {
      throw new Error(`ACM returned no details of ${CertificateArn}`);
    }
    return Certificate;
  } catch (error) {
    const known = matchError(error, acm.describeCertificate);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("ACMCertificate was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

/**
 * Returns the record of each domain. Waits while a new certificate doesn't
 * have them all yet, because ACM adds them a few seconds after the request.
 */
function validationRecords(
  certificate: Certificate,
  context: Parameters<typeof waiting>[1],
) {
  if (certificate.Type === "PRIVATE") return [];
  const options = certificate.DomainValidationOptions ?? [];
  const records = options.flatMap(({ DomainName, ResourceRecord }) =>
    ResourceRecord
      ? [
          {
            DomainName,
            ResourceRecord: {
              Name: ResourceRecord.Name,
              Type: ResourceRecord.Type,
              Value: ResourceRecord.Value,
            },
          },
        ]
      : [],
  );
  if (
    certificate.Status === "PENDING_VALIDATION" &&
    (records.length === 0 || records.length < options.length)
  ) {
    throw waiting("ACM to return the DNS validation records", context);
  }
  // Sorted, because AWS doesn't document the order.
  return records.sort((a, b) => (a.DomainName < b.DomainName ? -1 : 1));
}

async function readTags(CertificateArn: string): Promise<Tags> {
  const acm = awsCertificateManagerClient();
  try {
    const output = await acm.listTagsForCertificate({ CertificateArn });
    return tagsOfList(output.Tags, "Key", "Value");
  } catch (error) {
    const known = matchError(error, acm.listTagsForCertificate);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("ACMCertificate was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}
