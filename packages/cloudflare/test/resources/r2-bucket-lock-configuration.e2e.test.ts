import { expect, it } from "vitest";
import { api, bucketsWithPrefix, describeE2e, useProject } from "../e2e";

describeE2e("R2BucketLockConfiguration", () => {
  const project = useProject();
  const uploads = `${project.scope}uploads`;
  const archive = `${project.scope}archive`;
  const theirs = `${project.scope}theirs`;

  // Values that Cloudflare returns in another form or order. It orders the ids
  // of the emoji and of U+FFFF by UTF-16 code unit for the bucket in `weur`,
  // and by UTF-8 byte for the bucket in `eu`.
  const unusual = [
    {
      Id: "\uffff",
      Enabled: true,
      Condition: { Type: "Date", Date: "2031-06-15" },
    },
    {
      Id: "\u{1f600}",
      Enabled: false,
      Prefix: "",
      Condition: { Type: "Date", Date: "2020-06-15T23:30:00-05:00" },
    },
    {
      Id: " É✓ ",
      Enabled: true,
      Prefix: " e\u0301//*",
      Condition: { Type: "Age", MaxAgeSeconds: Number.MAX_SAFE_INTEGER },
    },
    {
      Id: "B",
      Enabled: true,
      Prefix: "b/",
      Condition: { Type: "Indefinite" },
    },
  ];

  const simple = [
    {
      Id: "logs",
      Enabled: true,
      Prefix: "logs/",
      Condition: { Type: "Age", MaxAgeSeconds: 60 },
    },
  ];
  const simpleStored = [
    {
      id: "logs",
      enabled: true,
      prefix: "logs/",
      condition: { type: "Age", maxAgeSeconds: 60 },
    },
  ];

  function writeProject({
    rules,
    withTheirs = false,
    withArchiveLock = true,
  }: {
    rules: object[];
    withTheirs?: boolean;
    withArchiveLock?: boolean;
  }) {
    const bucket = (name: string, rest: string) =>
      `{ config: { BucketName: ${JSON.stringify(name)}, StorageClass: "Standard", ${rest} } }`;
    const lock = (id: string, name: string, lockRules: object[]) =>
      `new r2.R2BucketLockConfiguration("${id}", { config: { Rules: ${JSON.stringify(lockRules)} }, dependencies: { bucket: ${name} } });`;
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      const uploads = new r2.R2Bucket("bucket:uploads", ${bucket(uploads, `Jurisdiction: "default", LocationHint: "weur"`)});
      const archive = new r2.R2Bucket("bucket:archive", ${bucket(archive, `Jurisdiction: "eu"`)});
      const theirs = new r2.R2Bucket("bucket:theirs", ${bucket(theirs, `Jurisdiction: "default"`)});

      ${lock("lock:uploads", "uploads", rules)}
      ${withArchiveLock ? lock("lock:archive", "archive", rules) : ""}
      ${withTheirs ? lock("lock:theirs", "theirs", simple) : ""}
      `,
    );
  }

  const lockOf = (
    method: "GET" | "PUT" | "DELETE",
    name: string,
    jurisdiction = "default",
    body?: object,
  ) =>
    api<{ rules: { id: string }[] }>(method, `/r2/buckets/${name}/lock`, body, {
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

  it("sets the rules of buckets in two jurisdictions", async () => {
    writeProject({ rules: unusual });
    await project.notation("deploy");

    for (const [name, jurisdiction] of [
      [uploads, "default"],
      [archive, "eu"],
    ] as const) {
      const { rules } = (await lockOf("GET", name, jurisdiction)).result;
      expect(rules).toHaveLength(4);
      expect(rules).toEqual(
        expect.arrayContaining([
          {
            id: "\uffff",
            enabled: true,
            condition: { type: "Date", date: "2031-06-15T00:00:00.000Z" },
          },
          {
            id: "\u{1f600}",
            enabled: false,
            prefix: "",
            condition: { type: "Date", date: "2020-06-16T04:30:00.000Z" },
          },
          {
            id: " É✓ ",
            enabled: true,
            prefix: " e\u0301//*",
            condition: { type: "Age", maxAgeSeconds: Number.MAX_SAFE_INTEGER },
          },
          {
            id: "B",
            enabled: true,
            prefix: "b/",
            condition: { type: "Indefinite" },
          },
        ]),
      );
    }
  });

  it("plans no change after the deploy, so the read matches the config", async () => {
    expect(await decisions()).toEqual({
      "cloudflare:r2-bucket:bucket:uploads": "noop",
      "cloudflare:r2-bucket:bucket:archive": "noop",
      "cloudflare:r2-bucket:bucket:theirs": "noop",
      "cloudflare:r2-bucket-lock-configuration:lock:uploads": "noop",
      "cloudflare:r2-bucket-lock-configuration:lock:archive": "noop",
    });
  });

  it("replaces the rules in place, and deletes the rules of a removed resource", async () => {
    writeProject({ rules: simple, withArchiveLock: false });
    expect(await decisions()).toMatchObject({
      "cloudflare:r2-bucket-lock-configuration:lock:uploads": "update",
    });
    await project.notation("deploy");

    expect((await lockOf("GET", uploads)).result.rules).toEqual(simpleStored);
    expect((await lockOf("GET", archive, "eu")).result.rules).toEqual([]);
  });

  it("creates rules again that were deleted outside notation", async () => {
    expect((await lockOf("DELETE", uploads)).errors).toEqual([]);

    await project.notation("deploy");

    expect((await lockOf("GET", uploads)).result.rules).toEqual(simpleStored);
  });

  it("doesn't take over rules that were set outside notation", async () => {
    const rules = [
      { id: "theirs", enabled: true, condition: { type: "Indefinite" } },
    ];
    expect((await lockOf("PUT", theirs, "default", { rules })).errors).toEqual(
      [],
    );
    writeProject({ rules: simple, withTheirs: true });

    await expect(project.notation("deploy")).rejects.toThrow(
      /already has lock rules/,
    );

    expect((await lockOf("GET", theirs)).result.rules).toEqual(rules);
  });

  it("deletes the rules and buckets on destroy", async () => {
    await project.notation("destroy");

    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
  });
});
