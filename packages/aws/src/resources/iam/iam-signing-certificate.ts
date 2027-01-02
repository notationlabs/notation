// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { iamClient } from "src/resources/utils/aws-clients";
import { findEntry } from "src/resources/utils/find-entry";
import { confirmDelete, readError } from "./errors";
import { IAMUser } from "./iam-user";
import {
  publicPartValue,
  setStatus,
  statusValue,
  upload,
  userNameValue,
  type CredentialStatus,
} from "./user-credential";

export type IAMSigningCertificateKey = {
  UserName: string;
  CertificateId: string;
};

export type IAMSigningCertificateUpdateParams = { Status?: CredentialStatus };

export type IAMSigningCertificateSchema = {
  Key: IAMSigningCertificateKey;
  CreateParams: {
    UserName: string;
    CertificateBody: string;
  } & IAMSigningCertificateUpdateParams;
  UpdateParams: IAMSigningCertificateUpdateParams;
  ReadResult: {};
};

const NAME = "IAMSigningCertificate";
const noun = "signing certificate";

const iamSigningCertificate = resource<IAMSigningCertificateSchema>({
  type: "aws/iam/IAMSigningCertificate",
  provider: "@notation/aws/resources",
  deletes: "certificate, which every app that signs with it needs",
  untested: true,
  readLagsCreate: true,
  // IAM refuses to delete a user that has a signing certificate.
  blocksDeleteOf: [IAMUser.type],
});

const iamSigningCertificateSchema = iamSigningCertificate.defineSchema({
  /**
   * The user that the certificate belongs to. It is required, because IAM
   * otherwise takes the user whose key signs the request.
   */
  UserName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: userNameValue(128),
  },
  /** The ID that IAM gives the certificate. */
  CertificateId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The X.509 certificate in PEM format, without its private key. */
  CertificateBody: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: publicPartValue,
  },
  /**
   * Whether IAM accepts the certificate. Without it, deploy leaves the status as
   * it is.
   */
  Status: { propertyType: "param", presence: "optional", value: statusValue },
} as const);

/**
 * Untested. Replacement is disabled. An X.509 certificate with which an IAM user
 * signs requests. IAM refuses a certificate that it already has, and deploy
 * doesn't take that one over.
 *
 * Follows the blueprint `aws/iam/signing-certificate` at version 1.0.0.
 */
export const IAMSigningCertificate =
  iamSigningCertificateSchema.defineOperations({
    create: async ({ UserName, CertificateBody, Status }) => {
      const { Certificate } = await upload({ noun, UserName }, Status, () =>
        iamClient().uploadSigningCertificate({ UserName, CertificateBody }),
      );
      if (!Certificate?.CertificateId) {
        throw new Error(
          `IAM didn't return the ID of the new signing certificate of ${UserName}. Check the user's certificates before you deploy again.`,
        );
      }
      return { CertificateId: Certificate.CertificateId };
    },

    read: async ({ UserName, CertificateId }) => ({
      UserName,
      CertificateId,
      Status: (await readCertificate({ UserName, CertificateId }))
        .Status as CredentialStatus,
    }),

    update: ({ UserName, CertificateId }, _patch, { Status }) =>
      setStatus(
        { noun, UserName },
        Status,
        async () => (await readCertificate({ UserName, CertificateId })).Status,
        (Status) =>
          iamClient().updateSigningCertificate({
            UserName,
            CertificateId,
            Status,
          }),
      ),

    delete: ({ UserName, CertificateId }) =>
      confirmDelete(
        iamClient().deleteSigningCertificate({ UserName, CertificateId }),
        "Check the user in IAM, then try again.",
      ),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? `Replacing this ${NAME} would delete the certificate while apps still sign with it. Declare another one with a new ID, move the apps to it, and then remove this one.`
        : undefined,
  });

export type IAMSigningCertificateInstance = InstanceType<
  typeof IAMSigningCertificate
>;

/** IAM has no call that reads one certificate. */
async function readCertificate({
  UserName,
  CertificateId,
}: IAMSigningCertificateKey) {
  const found = await findEntry(
    async (Marker) => {
      try {
        const page = await iamClient().listSigningCertificates({
          UserName,
          Marker,
        });
        return {
          entries: page.Certificates,
          next: page.IsTruncated ? page.Marker : undefined,
          more: page.IsTruncated,
        };
      } catch (error) {
        throw readError(NAME, error);
      }
    },
    (entry) => [entry.CertificateId],
    [CertificateId],
  );
  if (!found) throw new ResourceNotFoundError(`${NAME} was not found`);
  return found;
}
