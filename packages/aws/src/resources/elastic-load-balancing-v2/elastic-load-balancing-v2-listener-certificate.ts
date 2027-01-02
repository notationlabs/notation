// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { DescribeListenerCertificatesOutput } from "@notation/blueprints-aws-elastic-load-balancing-v2";
import { elasticLoadBalancingV2Client } from "./client";
import { ElasticLoadBalancingV2Listener } from "./elastic-load-balancing-v2-listener";
import { createError, readOrMissing, remove } from "./shared";

const NAME = "ElasticLoadBalancingV2ListenerCertificate";

export type ElasticLoadBalancingV2ListenerCertificateKey = {
  ListenerArn: string;
  CertificateArn: string;
};

export type ElasticLoadBalancingV2ListenerCertificateSchema = {
  Key: ElasticLoadBalancingV2ListenerCertificateKey;
  CreateParams: ElasticLoadBalancingV2ListenerCertificateKey;
  UpdateParams: {};
  ReadResult: {};
};

const elasticLoadBalancingV2ListenerCertificate =
  resource<ElasticLoadBalancingV2ListenerCertificateSchema>({
    type: "aws/elastic-load-balancing-v2/ElasticLoadBalancingV2ListenerCertificate",
    provider: "@notation/aws/resources/elastic-load-balancing-v2",
    deletes: "HTTPS for the domains of the certificate",
    untested: true,
    requireCreateResult: true,
    readLagsCreate: true,
    blocksDeleteOf: [ElasticLoadBalancingV2Listener.type],
  });

/**
 * Untested. Replacement is disabled. A further certificate of an HTTPS or TLS
 * listener, for other domains than the default certificate. Deploy refuses a
 * certificate that the listener already has. It never removes the default one,
 * which belongs to the listener.
 *
 * Follows the blueprint `aws/elastic-load-balancing-v2/listener-certificate` at version 1.0.0.
 */
export const ElasticLoadBalancingV2ListenerCertificate =
  elasticLoadBalancingV2ListenerCertificate
    .defineSchema({
      ListenerArn: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      /** The ARN of a certificate in ACM, or of one that IAM stores. */
      CertificateArn: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        secondaryKey: true,
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async (params, context) => {
        let existing;
        try {
          existing = await find(params);
        } catch (error) {
          throw createError(error, context);
        }
        if (existing) {
          throw new Error(
            `The listener already has the certificate ${params.CertificateArn}, and Notation can't confirm that this deployment added it. An interrupted deploy can have added it. If nothing else manages it, remove it from the listener and deploy again.`,
          );
        }
        try {
          await elasticLoadBalancingV2Client().addListenerCertificates({
            ListenerArn: params.ListenerArn,
            Certificates: [{ CertificateArn: params.CertificateArn }],
          });
        } catch (error) {
          throw createError(error, context);
        }
      },

      read: async (key) => {
        if (!(await readOrMissing(NAME, () => find(key)))) {
          throw new ResourceNotFoundError(`${NAME} was not found`);
        }
        return {
          ListenerArn: key.ListenerArn,
          CertificateArn: key.CertificateArn,
        };
      },

      // AWS refuses to remove a default certificate, and the listener can have
      // the same one as its default.
      delete: (key) =>
        remove(async () => {
          if (!(await find(key))) return;
          await elasticLoadBalancingV2Client().removeListenerCertificates({
            ListenerArn: key.ListenerArn,
            Certificates: [{ CertificateArn: key.CertificateArn }],
          });
        }),

      rejectChange: (_previous, _desired, { replace }) =>
        replace
          ? "Replacing this certificate would interrupt HTTPS for its domains. Declare the new certificate with another ID, deploy, then remove this one."
          : undefined,
    });

export type ElasticLoadBalancingV2ListenerCertificateInstance = InstanceType<
  typeof ElasticLoadBalancingV2ListenerCertificate
>;

type Entry = NonNullable<
  DescribeListenerCertificatesOutput["Certificates"]
>[number];

/**
 * Finds the certificate among the further ones. AWS lists the default one too,
 * and lists a certificate twice if it is both.
 */
async function find({
  ListenerArn,
  CertificateArn,
}: ElasticLoadBalancingV2ListenerCertificateKey): Promise<Entry | undefined> {
  const seen = new Set<string>();
  let Marker: string | undefined;
  do {
    const page =
      await elasticLoadBalancingV2Client().describeListenerCertificates({
        ListenerArn,
        Marker,
      });
    const entry = page.Certificates?.find(
      (certificate) =>
        certificate.CertificateArn === CertificateArn && !certificate.IsDefault,
    );
    if (entry) return entry;
    Marker = page.NextMarker || undefined;
    if (Marker && seen.has(Marker)) {
      throw new Error("The list of certificates returned the same page again");
    }
    if (Marker) seen.add(Marker);
  } while (Marker);
  return undefined;
}
