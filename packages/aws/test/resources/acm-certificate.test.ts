import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ResourceDeletionRefusedError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { ACMCertificate } from "src/resources/acm";
import { fakeDeploys, refusal } from "./fake-deploy";

const arnOf = (id: number) =>
  `arn:aws:acm:us-east-1:123456789012:certificate/${id}`;

type FakeCertificate = Record<string, any> & { tags: Map<string, string> };

let certificates: Map<string, FakeCertificate>;
let inUse: boolean;
let recordsAfter: number;
let fake: ReturnType<typeof fakeDeploys>;

const find = (arn: string) => {
  const found = certificates.get(arn);
  if (!found) throw refusal("ResourceNotFoundException");
  return found;
};

const answers: Record<string, (input: any) => unknown> = {
  RequestCertificate({ DomainName, SubjectAlternativeNames = [], Tags = [] }) {
    const CertificateArn = arnOf(certificates.size + 1);
    certificates.set(CertificateArn, {
      names: [DomainName, ...SubjectAlternativeNames],
      tags: new Map(Tags.map(({ Key, Value }: any) => [Key, Value])),
    });
    return { CertificateArn };
  },
  DescribeCertificate({ CertificateArn }) {
    const { names } = find(CertificateArn);
    const ready = recordsAfter-- <= 0;
    return {
      Certificate: {
        CertificateArn,
        Status: "PENDING_VALIDATION",
        Type: "AMAZON_ISSUED",
        DomainValidationOptions: names.map((DomainName: string) => ({
          DomainName,
          ValidationMethod: "DNS",
          ...(ready && {
            ResourceRecord: {
              Name: `_a.${DomainName}.`,
              Type: "CNAME",
              Value: "_b.acm-validations.aws.",
            },
          }),
        })),
      },
    };
  },
  ListTagsForCertificate: ({ CertificateArn }) => ({
    Tags: [...find(CertificateArn).tags].map(([Key, Value]) => ({
      Key,
      Value,
    })),
  }),
  AddTagsToCertificate({ CertificateArn, Tags }) {
    for (const { Key, Value } of Tags) {
      find(CertificateArn).tags.set(Key, Value);
    }
  },
  RemoveTagsFromCertificate({ CertificateArn, Tags }) {
    for (const { Key } of Tags) find(CertificateArn).tags.delete(Key);
  },
  DeleteCertificate({ CertificateArn }) {
    find(CertificateArn);
    if (inUse) throw refusal("ResourceInUseException");
    certificates.delete(CertificateArn);
  },
};

beforeEach(() => {
  certificates = new Map();
  inUse = false;
  recordsAfter = 0;
  fake = fakeDeploys("acm", "ACMClient", answers, [ACMCertificate]);
});
afterEach(() => fake.close());

type Config = NonNullable<
  ConstructorParameters<typeof ACMCertificate>[1]
>["config"];
const config = {
  DomainName: "www.example.com",
  SubjectAlternativeNames: ["example.com"],
  Tags: { team: "shop", stage: "one" },
} satisfies Config;
const deploy = (changes: Partial<Config> = {}) =>
  fake.deploy(() => {
    new ACMCertificate("site", { config: { ...config, ...changes } });
  });

describe("ACMCertificate", () => {
  it("requests a certificate with DNS validation and returns its records", async () => {
    await deploy();
    expect(fake.writes).toEqual([
      [
        "RequestCertificate",
        {
          DomainName: "www.example.com",
          SubjectAlternativeNames: ["example.com"],
          ValidationMethod: "DNS",
          Tags: [
            { Key: "stage", Value: "one" },
            { Key: "team", Value: "shop" },
          ],
          IdempotencyToken: expect.stringMatching(/^\w{32}$/),
        },
      ],
    ]);
    const { output } = await fake.record("site");
    expect(output.DomainValidationOptions).toEqual([
      {
        DomainName: "example.com",
        ResourceRecord: {
          Name: "_a.example.com.",
          Type: "CNAME",
          Value: "_b.acm-validations.aws.",
        },
      },
      {
        DomainName: "www.example.com",
        ResourceRecord: {
          Name: "_a.www.example.com.",
          Type: "CNAME",
          Value: "_b.acm-validations.aws.",
        },
      },
    ]);
    fake.writes.length = 0;
    await deploy();
    expect(fake.writes).toEqual([]);
  });

  it("sends no validation method for the certificate of a private CA", async () => {
    const CertificateAuthorityArn =
      "arn:aws:acm-pca:us-east-1:123456789012:certificate-authority/1";
    await deploy({ CertificateAuthorityArn });
    const [[, input]] = fake.writes as [[string, any]];
    expect(input.CertificateAuthorityArn).toBe(CertificateAuthorityArn);
    expect(input).not.toHaveProperty("ValidationMethod");
  });

  it("waits until ACM returns the DNS records", async () => {
    recordsAfter = 1;
    await deploy();
    expect(fake.calls()).toEqual(["RequestCertificate"]);
    const { output } = await fake.record("site");
    expect(output.DomainValidationOptions).toHaveLength(2);
  });

  it("changes only the tags that differ", async () => {
    await deploy();
    fake.writes.length = 0;
    await deploy({ Tags: { stage: "two", owner: "web" } });
    expect(fake.writes).toEqual([
      [
        "RemoveTagsFromCertificate",
        { CertificateArn: arnOf(1), Tags: [{ Key: "team" }] },
      ],
      [
        "AddTagsToCertificate",
        {
          CertificateArn: arnOf(1),
          Tags: [
            { Key: "owner", Value: "web" },
            { Key: "stage", Value: "two" },
          ],
        },
      ],
    ]);
  });

  it("refuses a change that would replace the certificate", async () => {
    await deploy();
    fake.writes.length = 0;
    await expect(
      deploy({ SubjectAlternativeNames: ["shop.example.com"] }),
    ).rejects.toThrow("Declare a second certificate with another ID");
    expect(fake.writes).toEqual([]);
    expect(certificates.size).toBe(1);
  });

  it("deletes the certificate, and counts a missing one as deleted", async () => {
    await deploy();
    await fake.destroy();
    expect(certificates.size).toBe(0);

    await deploy();
    certificates.clear();
    await fake.destroy();
    expect(await fake.record("site")).toBeUndefined();
  });

  it("waits for a while, and then keeps a certificate that is in use", async () => {
    certificates.set(arnOf(1), { names: [], tags: new Map() });
    inUse = true;
    const site = new ACMCertificate("site", { config });
    let context: ResourceOperationContext | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      const error = await site
        .delete({ CertificateArn: arnOf(1) }, {} as never, context)
        .catch((error) => error);
      expect(ResourceOperationPendingError.is(error)).toBe(true);
      context = error.callbackContext;
    }
    const error = await site
      .delete({ CertificateArn: arnOf(1) }, {} as never, context)
      .catch((error) => error);
    expect(ResourceDeletionRefusedError.is(error)).toBe(true);
    expect(certificates.size).toBe(1);
  });
});
