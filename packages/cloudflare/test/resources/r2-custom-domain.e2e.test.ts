/** @module-tag slow */
import { describe, expect, it } from "vitest";
import {
  api,
  bucketsWithPrefix,
  describeE2e,
  runPrefix,
  useProject,
} from "../e2e";

// A zone in the test account. The tests attach names under it, and never its
// apex.
const zoneName = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME!;
const zoneId = process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!;
const describeWithZone = zoneName && zoneId ? describeE2e : describe.skip;

type CustomDomain = {
  domain: string;
  enabled: boolean;
  zoneId: string;
  minTLS?: string;
  ciphers?: string[];
  status?: { ssl?: string; ownership?: string };
};

const cipher = "ECDHE-RSA-AES128-GCM-SHA256";

describeWithZone("R2CustomDomain", () => {
  const project = useProject();
  const assets = `${project.scope}assets`;
  const domain = `${runPrefix}-cdn.${zoneName}`;

  function writeProject(custom: object) {
    project.write(
      "infra/main.ts",
      `
      import { r2 } from "@notation/cloudflare/resources";

      const assets = new r2.R2Bucket("bucket:assets", {
        config: { BucketName: ${JSON.stringify(assets)}, Jurisdiction: "default", StorageClass: "Standard" },
      });
      new r2.R2CustomDomain("bucket:assets:cdn", {
        config: ${JSON.stringify({ Domain: domain, ZoneId: zoneId, ...custom })},
        dependencies: { bucket: assets },
      });
      `,
    );
  }

  // After an update, Cloudflare can read a domain's `enabled` as it was, even
  // after a read that showed the new value, next to its other settings as
  // they are now. Blueprint `cloudflare/r2/custom-domain` 3.5.0 records this
  // for up to 5.75 seconds, and it was seen once at 26.5 seconds, so the
  // tests poll until the domain shows what deploy sent.
  const settled = { timeout: 40_000, interval: 1_000 };

  /**
   * Whether Cloudflare's public resolver has an A record for the domain. The
   * status of the answer doesn't show it, because the test zone uses DNSSEC,
   * and a name that doesn't exist there gets status 0 without records.
   */
  async function hasDnsRecord(): Promise<boolean> {
    const response = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${domain}&type=A`,
      { headers: { accept: "application/dns-json" } },
    );
    const { Status, Answer = [] } = (await response.json()) as {
      Status: number;
      Answer?: { type: number }[];
    };
    // 0 is NOERROR and 3 is NXDOMAIN. Another status, such as SERVFAIL, says
    // nothing about the record.
    if (Status !== 0 && Status !== 3) {
      throw new Error(`Looking up ${domain} failed with DNS status ${Status}`);
    }
    return Answer.some(({ type }) => type === 1);
  }

  async function customDomain(): Promise<CustomDomain | undefined> {
    const response = await api<CustomDomain>(
      "GET",
      `/r2/buckets/${assets}/domains/custom/${domain}`,
    );
    if (response.status === 404) return undefined;
    if (!response.success) {
      throw new Error(
        `Reading the custom domain ${domain} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result;
  }

  it("attaches the domain to the bucket, and waits until its certificate is active", async () => {
    writeProject({ Enabled: true, MinTLS: "1.2", Ciphers: [cipher] });
    await project.notation("deploy");

    await expect.poll(customDomain, settled).toMatchObject({
      domain,
      enabled: true,
      zoneId,
      minTLS: "1.2",
      ciphers: [cipher],
      status: { ssl: "active", ownership: "active" },
    });
    // The domain has a public DNS record while it is attached, which the
    // destroy test checks is gone.
    await expect
      .poll(hasDnsRecord, { timeout: 120_000, interval: 5_000 })
      .toBe(true);
  }, 600_000);

  it("plans no change after the deploy, so the read matches the config", async () => {
    const plan = await project.plan();
    const decisions = Object.fromEntries(
      plan.nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
    expect(decisions).toEqual({
      "cloudflare:r2-bucket:bucket:assets": "noop",
      "cloudflare:r2-custom-domain:bucket:assets:cdn": "noop",
    });
  });

  it("disables the domain and removes its ciphers in place", async () => {
    writeProject({ Enabled: false, MinTLS: "1.3" });
    await project.notation("deploy");

    await expect
      .poll(customDomain, settled)
      .toMatchObject({ enabled: false, minTLS: "1.3" });
    expect((await customDomain())?.ciphers ?? []).toEqual([]);
  });

  it("fails to deploy a config without MinTLS, which Cloudflare can't remove", async () => {
    writeProject({ Enabled: false });

    await expect(project.notation("deploy")).rejects.toThrow(
      `Cloudflare can't remove MinTLS from the custom domain ${domain}.`,
    );
    expect(await customDomain()).toMatchObject({ minTLS: "1.3" });
  });

  it("attaches the domain again when it was removed outside notation", async () => {
    writeProject({ Enabled: false, MinTLS: "1.3" });
    const removed = await api(
      "DELETE",
      `/r2/buckets/${assets}/domains/custom/${domain}`,
    );
    expect(removed.errors).toEqual([]);

    await project.notation("deploy");

    await expect.poll(customDomain, settled).toMatchObject({
      domain,
      enabled: false,
      minTLS: "1.3",
    });
  }, 600_000);

  it("removes the domain and its DNS record, and deletes the bucket on destroy", async () => {
    await project.notation("destroy");

    expect(await bucketsWithPrefix(project.scope)).toEqual([]);
    // The e2e token can't read the zone's DNS records, so the test asks
    // public DNS. The zone has no wildcard record, so once Cloudflare removes
    // the domain's record the name has no A record. A resolver can keep an
    // answer for up to its TTL, so the poll allows 6 minutes.
    await expect
      .poll(hasDnsRecord, { timeout: 360_000, interval: 5_000 })
      .toBe(false);
  }, 600_000);
});
