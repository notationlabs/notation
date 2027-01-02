import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as v from "valibot";
import {
  collectResourceGraph,
  deferredOutputRef,
  onEvaluationEnd,
  resource,
  ResourceOperationPendingError,
  text,
  type ResourceOperationContext,
} from "@notation/resource";
import { CloudFrontDistribution } from "src/resources/cloudfront";
import { fakeDeploys, refusal } from "./fake-deploy";

const Id = "E1";
const ARN = `arn:aws:cloudfront::123456789012:distribution/${Id}`;
const secretText = "s3cret-header-value";

/** A source of a credential, whose version changes with `Version`. */
const Secret = resource<{
  Key: { Name: string };
  CreateParams: { Name: string };
  UpdateParams: {};
  ReadResult: {};
}>({ type: "test/fake/secret", deletes: false, provider: "test" })
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    Value: { propertyType: "credential", value: v.string() },
  })
  .defineOperations({
    create: async () => ({ Value: secretText }),
    read: async (key) => key,
    delete: async () => undefined,
  });

let live: { config: any; etag: number; status: string } | undefined;
let tags: Map<string, string>;
let refuse: { call: string; error: Error; times: number } | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const find = (id: string) => {
  if (!live || id !== Id) throw refusal("NoSuchDistribution", 404);
  return live;
};
const checked = (call: string, input: { Id: string; IfMatch?: string }) => {
  const found = find(input.Id);
  if (input.IfMatch !== `etag-${found.etag}`) {
    throw refusal("PreconditionFailed", 412);
  }
  refuseOnce(call);
  return found;
};
const refuseOnce = (call: string) => {
  if (refuse?.call === call && refuse.times-- > 0) throw refuse.error;
};

/** Returns the settings in the order and with the additions of CloudFront. */
const stored = (config: any) => {
  const sorted = structuredClone(config);
  const methods = ["HEAD", "DELETE", "POST", "GET", "OPTIONS", "PUT", "PATCH"];
  const byMethod = (a: string, b: string) =>
    methods.indexOf(a) - methods.indexOf(b);
  sorted.DefaultCacheBehavior.AllowedMethods.Items.sort(byMethod);
  sorted.DefaultCacheBehavior.AllowedMethods.CachedMethods.Items.sort(byMethod);
  sorted.CustomErrorResponses.Items?.sort(
    (a: any, b: any) => a.ErrorCode - b.ErrorCode,
  );
  for (const origin of sorted.Origins.Items) {
    origin.CustomOriginConfig?.OriginSslProtocols.Items.sort();
  }
  if (sorted.ViewerCertificate.CloudFrontDefaultCertificate) {
    sorted.ViewerCertificate = {
      CloudFrontDefaultCertificate: true,
      SSLSupportMethod: "vip",
      MinimumProtocolVersion: "TLSv1",
      CertificateSource: "cloudfront",
    };
  }
  return { ContinuousDeploymentPolicyId: "", Staging: false, ...sorted };
};

const answers: Record<string, (input: any) => unknown> = {
  CreateDistributionWithTags({ DistributionConfigWithTags }) {
    refuseOnce("CreateDistributionWithTags");
    const { DistributionConfig, Tags } = DistributionConfigWithTags;
    live = {
      config: stored(DistributionConfig),
      etag: 1,
      status: "InProgress",
    };
    tags = new Map(Tags.Items.map(({ Key, Value }: any) => [Key, Value]));
    return { Distribution: { Id, ARN } };
  },
  GetDistribution({ Id: id }) {
    const { config, etag, status } = find(id);
    return {
      ETag: `etag-${etag}`,
      Distribution: {
        Id,
        ARN,
        DomainName: "d1.cloudfront.net",
        Status: status,
        DistributionConfig: config,
      },
    };
  },
  UpdateDistribution(input) {
    const found = checked("UpdateDistribution", input);
    found.config = stored(input.DistributionConfig);
    found.etag++;
  },
  DisassociateDistributionWebACL(input) {
    const found = checked("DisassociateDistributionWebACL", input);
    found.config.WebACLId = "";
    found.etag++;
  },
  DeleteDistribution(input) {
    const found = checked("DeleteDistribution", input);
    if (found.config.Enabled || found.status !== "Deployed") {
      throw refusal("DistributionNotDisabled", 409);
    }
    live = undefined;
  },
  ListTagsForResource: () => ({
    Tags: { Items: [...tags].map(([Key, Value]) => ({ Key, Value })) },
  }),
  TagResource({ Tags }) {
    for (const { Key, Value } of Tags.Items) tags.set(Key, Value);
  },
  UntagResource({ TagKeys }) {
    for (const key of TagKeys.Items) tags.delete(key);
  },
};

beforeEach(() => {
  live = undefined;
  tags = new Map();
  refuse = undefined;
  fake = fakeDeploys("cloudfront", "CloudFrontClient", answers, [
    CloudFrontDistribution,
    Secret,
  ]);
});
afterEach(() => fake.close());

type Config = NonNullable<
  ConstructorParameters<typeof CloudFrontDistribution>[1]
>["config"];

const config = {
  Enabled: true,
  Origins: [
    {
      Id: "api",
      DomainName: "api.example.com",
      CustomOriginConfig: {
        HTTPPort: 80,
        HTTPSPort: 443,
        OriginProtocolPolicy: "https-only",
        OriginSslProtocols: ["TLSv1.2", "TLSv1.1"],
      },
    },
    {
      Id: "files",
      DomainName: "files.s3.eu-west-2.amazonaws.com",
      S3OriginConfig: {},
      OriginAccessControlId: "OAC1",
    },
  ],
  DefaultCacheBehavior: {
    TargetOriginId: "api",
    ViewerProtocolPolicy: "redirect-to-https",
    CachePolicyId: "policy-1",
    AllowedMethods: [
      "GET",
      "HEAD",
      "OPTIONS",
      "PUT",
      "POST",
      "PATCH",
      "DELETE",
    ],
  },
  CustomErrorResponses: [
    { ErrorCode: 503, ErrorCachingMinTTL: 0 },
    { ErrorCode: 404, ErrorCachingMinTTL: 10, ResponsePagePath: "/404.html" },
  ],
  Tags: { team: "shop" },
} satisfies Config;

const deploy = (
  changes: Partial<Config> = {},
  headers?: (secret: InstanceType<typeof Secret>) => object,
) =>
  fake.deploy(() => {
    const secret = new Secret("secret", { config: { Name: "secret" } });
    new CloudFrontDistribution("site", {
      config: {
        ...config,
        ...changes,
        ...(headers && { OriginCustomHeaders: headers(secret) as any }),
      },
    });
  });
const declaredHeader = (secret: InstanceType<typeof Secret>) => ({
  api: { "X-Origin-Verify": secret.credentials.Value },
});

const site = () => new CloudFrontDistribution("site", { config });
const pending = async (operation: Promise<unknown>) => {
  const error = await operation.then(
    () => undefined,
    (error) => error,
  );
  expect(ResourceOperationPendingError.is(error), String(error)).toBe(true);
  return error.callbackContext as ResourceOperationContext;
};

describe("CloudFrontDistribution", () => {
  it("creates with every default, and then sees no difference", async () => {
    await deploy();
    expect(fake.calls()).toEqual(["CreateDistributionWithTags"]);
    const { DistributionConfig, Tags } =
      fake.writes[0]![1].DistributionConfigWithTags;
    expect(Tags).toEqual({ Items: [{ Key: "team", Value: "shop" }] });
    expect(DistributionConfig).toMatchObject({
      CallerReference: expect.stringMatching(/^[\w-]{36}$/),
      Comment: "",
      Aliases: { Quantity: 0 },
      PriceClass: "PriceClass_All",
      HttpVersion: "http2",
      IsIPV6Enabled: true,
      WebACLId: "",
      ViewerCertificate: { CloudFrontDefaultCertificate: true },
      Restrictions: {
        GeoRestriction: { RestrictionType: "none", Quantity: 0 },
      },
      CacheBehaviors: { Quantity: 0 },
      DefaultCacheBehavior: {
        TargetOriginId: "api",
        AllowedMethods: {
          Quantity: 7,
          CachedMethods: { Quantity: 2, Items: ["GET", "HEAD"] },
        },
        Compress: false,
        TrustedKeyGroups: { Enabled: false, Quantity: 0 },
      },
    });
    expect(DistributionConfig.Origins.Items[1]).toMatchObject({
      CustomHeaders: { Quantity: 0 },
      S3OriginConfig: { OriginAccessIdentity: "", OriginReadTimeout: 30 },
      ConnectionAttempts: 3,
      OriginShield: { Enabled: false },
    });

    fake.writes.length = 0;
    await deploy();
    expect(fake.calls()).toEqual([]);
  });

  it("repairs drift, and keeps the settings that it doesn't manage", async () => {
    await deploy();
    live!.status = "Deployed";
    live!.config.ContinuousDeploymentPolicyId = "blue-green";
    live!.config.WebACLId = "set-by-firewall-manager";
    live!.config.DefaultCacheBehavior.ViewerProtocolPolicy = "allow-all";
    const { CallerReference } = live!.config;
    fake.writes.length = 0;
    await deploy();
    expect(fake.writes).toEqual([
      [
        "UpdateDistribution",
        {
          Id,
          IfMatch: "etag-1",
          DistributionConfig: expect.objectContaining({
            CallerReference,
            ContinuousDeploymentPolicyId: "blue-green",
            Staging: false,
            WebACLId: "set-by-firewall-manager",
            DefaultCacheBehavior: expect.objectContaining({
              ViewerProtocolPolicy: "redirect-to-https",
            }),
          }),
        },
      ],
    ]);
  });

  it("returns only what differs from config when something drifted", async () => {
    await deploy();
    live!.config.Origins.Items[0].ConnectionAttempts = 1;
    const read: any = await site().read!({ Id }, undefined, config as never);
    expect(read.Origins).toEqual([
      { ...config.Origins[0], ConnectionAttempts: 1 },
      config.Origins[1],
    ]);
    expect(read.CustomErrorResponses).toEqual(config.CustomErrorResponses);
  });

  it("changes only the tags when only they differ", async () => {
    await deploy();
    fake.writes.length = 0;
    await deploy({ Tags: { owner: "web" } });
    expect(fake.calls()).toEqual(["UntagResource", "TagResource"]);
    expect([...tags]).toEqual([["owner", "web"]]);
  });

  it("waits until an update is deployed, and sends it once", async () => {
    await deploy();
    fake.writes.length = 0;
    const params = { ...config, Comment: "new" } as never;
    const patch = { Comment: "new" } as never;
    const update = (context?: ResourceOperationContext) =>
      site().update!({ Id }, patch, params, {} as never, context);
    const context = await pending(update());
    await pending(update(context));
    live!.status = "Deployed";
    await update(context);
    expect(fake.calls()).toEqual(["UpdateDistribution"]);
  });

  it("starts again from the new settings after another change", async () => {
    await deploy();
    live!.status = "Deployed";
    refuse = {
      call: "UpdateDistribution",
      error: refusal("PreconditionFailed", 412),
      times: 1,
    };
    const update = (context?: ResourceOperationContext) =>
      site().update!(
        { Id },
        { Comment: "new" } as never,
        { ...config, Comment: "new" } as never,
        {} as never,
        context,
      );
    await update(await pending(update()));
    expect(live!.config.Comment).toBe("new");
  });

  it("makes another distribution when the recorded one is gone", async () => {
    await deploy();
    live = undefined;
    fake.writes.length = 0;
    await deploy();
    expect(fake.calls()).toEqual(["CreateDistributionWithTags"]);
  });

  it("doesn't take over the distribution that has the alias", async () => {
    refuse = {
      call: "CreateDistributionWithTags",
      error: refusal("CNAMEAlreadyExists", 409),
      times: 9,
    };
    await expect(deploy()).rejects.toThrow("CNAMEAlreadyExists");
    expect(fake.calls()).toEqual(["CreateDistributionWithTags"]);
    expect(await fake.record("site")).toBeUndefined();
  });

  it("waits for a certificate that ACM hasn't issued", async () => {
    refuse = {
      call: "CreateDistributionWithTags",
      error: refusal("InvalidViewerCertificate"),
      times: 1,
    };
    const ViewerCertificate = {
      ACMCertificateArn: "arn:aws:acm:us-east-1:123456789012:certificate/abc",
      SSLSupportMethod: "sni-only",
      MinimumProtocolVersion: "TLSv1.2_2021",
    };
    const context = await pending(
      site().create({ ...config, ViewerCertificate } as never),
    );
    // Without a context, deploy knows that nothing was made.
    expect(context).toBeUndefined();

    refuse.times = 1;
    await expect(site().create(config as never)).rejects.toThrow(
      "InvalidViewerCertificate",
    );
  });

  it("refuses a certificate outside us-east-1", async () => {
    await expect(
      deploy({
        ViewerCertificate: {
          ACMCertificateArn:
            "arn:aws:acm:eu-west-2:123456789012:certificate/abc",
          SSLSupportMethod: "sni-only",
          MinimumProtocolVersion: "TLSv1.2_2021",
        },
      }),
    ).rejects.toThrow("ViewerCertificate");
    expect(fake.calls()).toEqual([]);
  });

  describe("WebACLId", () => {
    const arn =
      "arn:aws:wafv2:us-east-1:123456789012:global/webacl/shop/11111111";

    it("is detached when it leaves config", async () => {
      await deploy({ WebACLId: arn });
      expect(live!.config.WebACLId).toBe(arn);
      live!.status = "Deployed";
      fake.writes.length = 0;
      await deploy();
      expect(fake.calls()).toEqual(["DisassociateDistributionWebACL"]);
      expect(live!.config.WebACLId).toBe("");
    });

    it("stays when someone else has attached another one", async () => {
      await deploy({ WebACLId: arn });
      live!.status = "Deployed";
      live!.config.WebACLId = `${arn}2`;
      await site().update!(
        { Id },
        { WebACLId: undefined } as never,
        config as never,
        { WebACLId: arn } as never,
      );
      expect(live!.config.WebACLId).toBe(`${arn}2`);
    });
  });

  describe("OriginCustomHeaders", () => {
    const sent = (index: number) =>
      (
        fake.writes[index]![1].DistributionConfigWithTags ??
        fake.writes[index]![1]
      ).DistributionConfig.Origins.Items[0].CustomHeaders;
    const header = {
      Quantity: 1,
      Items: [{ HeaderName: "X-Origin-Verify", HeaderValue: secretText }],
    };

    it("sends the secret, and keeps it out of state and events", async () => {
      await deploy({}, declaredHeader);
      expect(sent(0)).toEqual(header);
      live!.status = "Deployed";
      fake.writes.length = 0;

      await deploy({}, declaredHeader);
      expect(fake.calls()).toEqual([]);

      // An update of another setting must keep the header.
      await deploy({ Comment: "new" }, declaredHeader);
      expect(fake.calls()).toEqual(["UpdateDistribution"]);
      expect(sent(0)).toEqual(header);

      const record = await fake.record("site");
      expect(JSON.stringify(record)).not.toContain(secretText);
      expect(record.output.OriginCustomHeaders).toEqual({
        api: { "X-Origin-Verify": { $credential: expect.anything() } },
      });
      expect(fake.reported()).not.toContain(secretText);
    });

    it("puts a missing header back, and removes one from elsewhere", async () => {
      await deploy({}, declaredHeader);
      live!.status = "Deployed";
      live!.config.Origins.Items[0].CustomHeaders = {
        Quantity: 1,
        Items: [{ HeaderName: "X-Other", HeaderValue: "other-secret" }],
      };
      fake.writes.length = 0;
      await deploy({}, declaredHeader);
      expect(sent(0)).toEqual(header);
      expect(JSON.stringify(await fake.record("site"))).not.toContain(
        "other-secret",
      );
      expect(fake.reported()).not.toContain("other-secret");
    });

    it("removes the headers that config no longer has", async () => {
      await deploy({}, declaredHeader);
      live!.status = "Deployed";
      fake.writes.length = 0;
      await deploy();
      expect(sent(0)).toEqual({ Quantity: 0 });
    });

    it("refuses a value as text, without repeating it", async () => {
      const error: any = await deploy({}, () => ({
        api: { "X-Origin-Verify": "plain-text" },
      })).catch((error) => error);
      expect(error.message).toContain("Expected a credential");
      expect(error.message).not.toContain("plain-text");
      expect(fake.calls()).toEqual([]);
    });

    it("refuses an origin that doesn't exist before any call", async () => {
      await expect(
        deploy({}, (secret) => ({
          typo: { "X-Origin-Verify": secret.credentials.Value },
        })),
      ).rejects.toThrow("typo");
      expect(fake.calls()).toEqual([]);
    });
  });

  it.each([
    ["Comment", (value: any) => ({ Comment: value })],
    [
      "Origins",
      (OriginPath: any) => ({
        Origins: [{ ...config.Origins[0]!, OriginPath }],
      }),
    ],
  ])("refuses a credential in %s before any call", async (name, changes) => {
    await expect(
      fake.deploy(() => {
        const secret = new Secret("secret", { config: { Name: "secret" } });
        new CloudFrontDistribution("site", {
          config: { ...config, ...changes(secret.credentials.Value) } as any,
        });
      }),
    ).rejects.toThrow(`${name} of`);
    expect(fake.calls()).toEqual([]);
    expect(fake.reported()).not.toContain(secretText);
  });

  // The URL of a Worker is such a ref.
  it.each([
    ["whole", (host: any) => host, "late.example.com"],
    [
      "through map()",
      (host: any) => host.map((name: string) => `www.${name}`),
      "www.late.example.com",
    ],
    ["in text", (host: any) => text`api.${host}`, "api.late.example.com"],
  ])(
    "takes an origin from a resource that is built after the modules load, %s",
    async (_name, place, expected) => {
      await fake.deploy(() => {
        let late: InstanceType<typeof Secret>;
        onEvaluationEnd(() => {
          late = new Secret("late", { config: { Name: "late.example.com" } });
        });
        const host = deferredOutputRef({
          resourceId: Secret.resourceId("late"),
          key: "Name",
          resolve: () => late,
        });
        const [api, files] = config.Origins;
        new CloudFrontDistribution("site", {
          config: {
            ...config,
            Origins: [{ ...api!, DomainName: place(host) }, files!],
          } as any,
        });
      });
      expect(live!.config.Origins.Items[0].DomainName).toBe(expected);
    },
  );

  it("doesn't check for credentials when the declaration checks are off, as in a destroy", async () => {
    const declare = () => {
      const secret = new Secret("secret", { config: { Name: "secret" } });
      new CloudFrontDistribution("site", {
        config: { ...config, Comment: secret.credentials.Value } as any,
      });
    };
    await expect(collectResourceGraph(declare)).rejects.toThrow("Comment of");
    await collectResourceGraph(declare, { declarationChecks: false });
  });

  it("disables, waits and then deletes", async () => {
    await deploy({}, declaredHeader);
    fake.writes.length = 0;
    const remove = (context?: ResourceOperationContext) =>
      site().delete({ Id }, {} as never, context);

    let context = await pending(remove());
    expect(fake.writes).toEqual([
      [
        "UpdateDistribution",
        {
          Id,
          IfMatch: "etag-1",
          DistributionConfig: expect.objectContaining({ Enabled: false }),
        },
      ],
    ]);
    // A later destroy starts without the context, and must not disable again.
    context = await pending(remove());
    live!.status = "Deployed";
    refuse = {
      call: "DeleteDistribution",
      error: refusal("DistributionNotDisabled", 409),
      times: 1,
    };
    context = await pending(remove(context));
    await remove(context);
    expect(live).toBeUndefined();
    await remove();
    expect(fake.calls()).toEqual([
      "UpdateDistribution",
      "DeleteDistribution",
      "DeleteDistribution",
    ]);
  });

  it("keeps the record when the delete fails", async () => {
    await deploy();
    live!.status = "Deployed";
    live!.config.Enabled = false;
    refuse = {
      call: "DeleteDistribution",
      error: refusal("AccessDenied", 403),
      times: 9,
    };
    await expect(fake.destroy()).rejects.toThrow("AccessDenied");
    expect(await fake.record("site")).toBeDefined();
  });
});
