import { expect, it } from "vitest";
import {
  api,
  bucketsWithPrefix,
  describeE2e,
  useProject,
  type ApiResponse,
} from "../e2e";

type Rule = { id: string; [key: string]: unknown };

const defaultRule = {
  id: "Default Multipart Abort Rule",
  enabled: true,
  conditions: {},
  abortMultipartUploadsTransition: {
    condition: { type: "Age", maxAge: 604800 },
  },
};

describeE2e("R2LifecycleRule and R2PublicAccess", () => {
  const project = useProject();
  const uploads = `${project.scope}uploads`;
  const archive = `${project.scope}archive`;

  function writeProject({
    expire,
    withArchiveRule,
    publicAccess,
  }: {
    expire: object;
    withArchiveRule: boolean;
    publicAccess: boolean;
  }) {
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      const uploads = new r2.R2Bucket("bucket:uploads", {
        config: { BucketName: ${JSON.stringify(uploads)}, Jurisdiction: "default", StorageClass: "Standard" },
      });
      const archive = new r2.R2Bucket("bucket:archive", {
        config: { BucketName: ${JSON.stringify(archive)}, Jurisdiction: "eu", StorageClass: "Standard" },
      });

      new r2.R2LifecycleRule("rule:expire", {
        config: ${JSON.stringify(expire)},
        dependencies: { bucket: uploads },
      });
      ${
        withArchiveRule
          ? `new r2.R2LifecycleRule("rule:archive", {
        config: {
          RuleId: "archive",
          Enabled: true,
          Prefix: "old/",
          DeleteObjectsTransition: { Condition: { Type: "Date", Date: "2031-06-15" } },
          StorageClassTransitions: [{ Condition: { Type: "Age", MaxAge: 2592000 }, StorageClass: "InfrequentAccess" }],
        },
        dependencies: { bucket: uploads },
      });`
          : ""
      }
      new r2.R2LifecycleRule("rule:eu", {
        config: {
          RuleId: "abort-uploads",
          Enabled: true,
          Prefix: "",
          AbortMultipartUploadsTransition: { Condition: { Type: "Age", MaxAge: 172800 } },
        },
        dependencies: { bucket: archive },
      });
      ${
        publicAccess
          ? `new r2.R2PublicAccess("bucket:uploads:public", { config: {}, dependencies: { bucket: uploads } });`
          : ""
      }
      `,
    );
  }

  // A test reads straight after a deploy that may have created a bucket
  // again, and for a few seconds after a bucket's create Cloudflare can
  // answer reads of it with 10006, as if it didn't exist. The resources try
  // again while it does, and these reads do too, for up to 20 seconds.
  async function readBucket<T>(
    path: string,
    headers?: Record<string, string>,
  ): Promise<ApiResponse<T>> {
    const until = Date.now() + 20_000;
    for (;;) {
      const response = await api<T>("GET", path, undefined, headers);
      const missing = response.errors.some((error) => error.code === 10006);
      if (!missing || Date.now() >= until) return response;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  async function rulesOf(name: string, jurisdiction: string): Promise<Rule[]> {
    const response = await readBucket<{ rules: Rule[] }>(
      `/r2/buckets/${name}/lifecycle`,
      { "cf-r2-jurisdiction": jurisdiction },
    );
    if (!response.success) {
      throw new Error(
        `Reading the lifecycle rules of ${name} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    // Rules that don't depend on each other are created in no set order, so
    // the rules are compared by id.
    return response.result.rules.sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  // After a change, Cloudflare can read the r2.dev access of a bucket as it
  // was, flipping between the old and the new value (blueprint
  // `cloudflare/r2/managed-domain` 1.0.0 records up to 14.25 seconds), so
  // the tests poll until it shows what deploy sent.
  const settled = { timeout: 40_000, interval: 1_000 };

  async function managedDomain(name: string) {
    const response = await readBucket<{ enabled: boolean; domain: string }>(
      `/r2/buckets/${name}/domains/managed`,
    );
    if (!response.success) {
      throw new Error(
        `Reading the r2.dev domain of ${name} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result;
  }

  const expire = {
    RuleId: "expire",
    Enabled: true,
    Prefix: "tmp/",
    DeleteObjectsTransition: { Condition: { Type: "Age", MaxAge: 86400 } },
  };

  it("creates the rules next to Cloudflare's default rule, and turns on public access", async () => {
    writeProject({ expire, withArchiveRule: true, publicAccess: true });
    await project.notation("deploy");

    expect(await rulesOf(uploads, "default")).toEqual([
      defaultRule,
      {
        id: "archive",
        enabled: true,
        conditions: { prefix: "old/" },
        deleteObjectsTransition: {
          condition: { type: "Date", date: "2031-06-15T00:00:00.000Z" },
        },
        storageClassTransitions: [
          {
            condition: { type: "Age", maxAge: 2592000 },
            storageClass: "InfrequentAccess",
          },
        ],
      },
      {
        id: "expire",
        enabled: true,
        conditions: { prefix: "tmp/" },
        deleteObjectsTransition: { condition: { type: "Age", maxAge: 86400 } },
      },
    ]);
    expect(await rulesOf(archive, "eu")).toEqual([
      defaultRule,
      {
        id: "abort-uploads",
        enabled: true,
        conditions: { prefix: "" },
        abortMultipartUploadsTransition: {
          condition: { type: "Age", maxAge: 172800 },
        },
      },
    ]);
    await expect
      .poll(() => managedDomain(uploads), settled)
      .toMatchObject({
        enabled: true,
        domain: expect.stringMatching(/^pub-[0-9a-f]{32}\.r2\.dev$/),
      });
  });

  it("plans no change after the deploy, so the read matches the config", async () => {
    const plan = await project.plan();
    const decisions = Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
    expect(decisions).toEqual({
      "cloudflare:r2-bucket:bucket:uploads": "noop",
      "cloudflare:r2-bucket:bucket:archive": "noop",
      "cloudflare:r2-lifecycle-rule:rule:expire": "noop",
      "cloudflare:r2-lifecycle-rule:rule:archive": "noop",
      "cloudflare:r2-lifecycle-rule:rule:eu": "noop",
      "cloudflare:r2-public-access:bucket:uploads:public": "noop",
    });
  });

  it("updates a rule in place, deletes a removed rule, and turns off public access", async () => {
    writeProject({
      expire: {
        ...expire,
        Enabled: false,
        Prefix: "scratch/",
        AbortMultipartUploadsTransition: {
          Condition: { Type: "Age", MaxAge: 3600 },
        },
      },
      withArchiveRule: false,
      publicAccess: false,
    });
    await project.notation("deploy");

    expect(await rulesOf(uploads, "default")).toEqual([
      defaultRule,
      {
        id: "expire",
        enabled: false,
        conditions: { prefix: "scratch/" },
        deleteObjectsTransition: { condition: { type: "Age", maxAge: 86400 } },
        abortMultipartUploadsTransition: {
          condition: { type: "Age", maxAge: 3600 },
        },
      },
    ]);
    expect((await rulesOf(archive, "eu")).map((rule) => rule.id)).toEqual([
      defaultRule.id,
      "abort-uploads",
    ]);
    await expect
      .poll(() => managedDomain(uploads), settled)
      .toMatchObject({ enabled: false });
  });

  it("recreates a rule that was deleted outside notation", async () => {
    const rules = await rulesOf(uploads, "default");
    const put = await api("PUT", `/r2/buckets/${uploads}/lifecycle`, {
      rules: rules.filter((rule) => rule.id !== "expire"),
    });
    expect(put.errors).toEqual([]);

    await project.notation("deploy");

    expect((await rulesOf(uploads, "default")).map((rule) => rule.id)).toEqual([
      defaultRule.id,
      "expire",
    ]);
  });

  it("removes a param that was removed from the config", async () => {
    const { Prefix: _, ...withoutPrefix } = expire;
    writeProject({
      expire: withoutPrefix,
      withArchiveRule: false,
      publicAccess: true,
    });
    await project.notation("deploy");

    expect(
      (await rulesOf(uploads, "default")).find((rule) => rule.id === "expire"),
    ).toEqual({
      id: "expire",
      enabled: true,
      conditions: {},
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 86400 } },
    });
    await expect
      .poll(() => managedDomain(uploads), settled)
      .toMatchObject({ enabled: true });
  });

  it("recreates the rule and public access when the bucket was deleted outside notation", async () => {
    const deleted = await api("DELETE", `/r2/buckets/${uploads}`);
    expect(deleted.errors).toEqual([]);
    // Cloudflare refuses a bucket with a deleted bucket's name for 60
    // seconds (10073). R2Bucket would try the create again until then.
    await new Promise((resolve) => setTimeout(resolve, 65_000));

    await project.notation("deploy");

    expect((await rulesOf(uploads, "default")).map((rule) => rule.id)).toEqual([
      defaultRule.id,
      "expire",
    ]);
    await expect
      .poll(() => managedDomain(uploads), settled)
      .toMatchObject({ enabled: true });
  });

  it("deletes the rules and buckets on destroy", async () => {
    await project.notation("destroy");

    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
  });
});
