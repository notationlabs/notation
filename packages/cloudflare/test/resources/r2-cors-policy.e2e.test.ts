import { expect, it } from "vitest";
import { api, bucketsWithPrefix, describeE2e, useProject } from "../e2e";

describeE2e("R2CorsPolicy", () => {
  const project = useProject();
  const uploads = `${project.scope}uploads`;
  const archive = `${project.scope}archive`;
  const theirs = `${project.scope}theirs`;

  // Values that Cloudflare could store in another form.
  const unusual = [
    {
      Id: " É✓ ",
      Allowed: {
        Methods: ["PUT", "GET", "PUT"],
        Origins: [
          "https://z.example.com",
          "https://*.Example.com",
          "http://[::1]:3000",
          "capacitor://MyApp",
        ],
        Headers: ["X-B", "x-a", "X-B", "x-*"],
      },
      ExposeHeaders: [],
      MaxAgeSeconds: 0,
    },
    { Id: "", Allowed: { Methods: ["HEAD"], Origins: ["*"], Headers: [] } },
  ];

  const simple = [
    { Allowed: { Methods: ["GET"], Origins: ["https://example.com"] } },
  ];

  function writeProject({
    rules,
    withTheirs = false,
    withArchivePolicy = true,
  }: {
    rules: object[];
    withTheirs?: boolean;
    withArchivePolicy?: boolean;
  }) {
    const bucket = (name: string, jurisdiction: string) =>
      `{ config: { BucketName: ${JSON.stringify(name)}, Jurisdiction: "${jurisdiction}", StorageClass: "Standard" } }`;
    const policy = (id: string, name: string, policyRules: object[]) =>
      `new r2.R2CorsPolicy("${id}", { config: { Rules: ${JSON.stringify(policyRules)} }, dependencies: { bucket: ${name} } });`;
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      const uploads = new r2.R2Bucket("bucket:uploads", ${bucket(uploads, "default")});
      const archive = new r2.R2Bucket("bucket:archive", ${bucket(archive, "eu")});
      const theirs = new r2.R2Bucket("bucket:theirs", ${bucket(theirs, "default")});

      ${policy("cors:uploads", "uploads", rules)}
      ${withArchivePolicy ? policy("cors:archive", "archive", simple) : ""}
      ${withTheirs ? policy("cors:theirs", "theirs", simple) : ""}
      `,
    );
  }

  const cors = (
    method: "GET" | "PUT" | "DELETE",
    name: string,
    jurisdiction = "default",
    body?: object,
  ) =>
    api<{ rules: unknown[] }>(method, `/r2/buckets/${name}/cors`, body, {
      "cf-r2-jurisdiction": jurisdiction,
    });

  async function decisions(): Promise<Record<string, string>> {
    const plan = await project.plan();
    return Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  }

  it("sets the policy of buckets in two jurisdictions", async () => {
    writeProject({ rules: unusual });
    await project.notation("deploy");

    expect((await cors("GET", uploads)).result.rules).toEqual([
      {
        id: " É✓ ",
        allowed: {
          methods: ["PUT", "GET", "PUT"],
          origins: unusual[0]!.Allowed.Origins,
          headers: ["X-B", "x-a", "X-B", "x-*"],
        },
        exposeHeaders: [],
        maxAgeSeconds: 0,
      },
      { id: "", allowed: { methods: ["HEAD"], origins: ["*"], headers: [] } },
    ]);
    expect((await cors("GET", archive, "eu")).result.rules).toEqual([
      { allowed: { methods: ["GET"], origins: ["https://example.com"] } },
    ]);
  });

  it("plans no change after the deploy, so the read matches the config", async () => {
    expect(await decisions()).toEqual({
      "cloudflare:r2-bucket:bucket:uploads": "noop",
      "cloudflare:r2-bucket:bucket:archive": "noop",
      "cloudflare:r2-bucket:bucket:theirs": "noop",
      "cloudflare:r2-cors-policy:cors:uploads": "noop",
      "cloudflare:r2-cors-policy:cors:archive": "noop",
    });
  });

  it("replaces the rules in place, and deletes a removed policy", async () => {
    writeProject({ rules: simple, withArchivePolicy: false });
    expect(await decisions()).toMatchObject({
      "cloudflare:r2-cors-policy:cors:uploads": "update",
    });
    await project.notation("deploy");

    expect((await cors("GET", uploads)).result.rules).toEqual([
      { allowed: { methods: ["GET"], origins: ["https://example.com"] } },
    ]);
    expect((await cors("GET", archive, "eu")).errors).toMatchObject([
      { code: 10059 },
    ]);
  });

  it("creates a policy again that was deleted outside notation", async () => {
    expect((await cors("DELETE", uploads)).errors).toEqual([]);

    await project.notation("deploy");

    expect((await cors("GET", uploads)).result.rules).toHaveLength(1);
  });

  it("doesn't take over a policy that was set outside notation", async () => {
    const rules = [
      { id: "theirs", allowed: { methods: ["PUT"], origins: ["*"] } },
    ];
    expect((await cors("PUT", theirs, "default", { rules })).errors).toEqual(
      [],
    );
    writeProject({ rules: simple, withTheirs: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /already has a CORS policy/,
    );

    expect((await cors("GET", theirs)).result.rules).toEqual(rules);
  });

  it("deletes the policies and buckets on destroy", async () => {
    await project.notation("destroy");

    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
  });
});
